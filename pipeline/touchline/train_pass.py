"""TOUCHLINE pass-completion model, trained on real Metrica passes with tracking context.

Label: PASS (completed) vs BALL LOST by a pass-like action (interception / plain loss / cross
intercepted / header lost). Thefts (dribbles tackled) are excluded.

Intended target. A failed pass has no known receiver, and its recorded end point is the
interception point, which would leak the label. So for every pass (completed or not) the
target is estimated the same way, the way the live engine sees options: the teammate whose
position at the moment of the pass best matches the ball's initial direction (first 0.24 s).
How often this matches the annotated receiver on completed passes is reported.

Features (all from tracking at the pass frame, rotated so the passer's team attacks +x):
  distance, forward gain, target x, |target y|, passer pressure (nearest opponent), target's
  nearest opponent, min opponent distance to the lane, opponents within 2.5 m of the lane,
  physics time margin (min over lane points of opponent arrival time - ball arrival time,
  reaction 0.7 s, 7 m/s players, 15 m/s ball).

Models compared on the held-out match (game 2): base rate, distance-only logistic, physics
margin only, full logistic regression (deployed), gradient boosting.

Usage: python pipeline/touchline/train_pass.py
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

ROOT = Path(__file__).resolve().parents[2]
PROC = ROOT / "pipeline" / "touchline_cache" / "proc"
OUT = ROOT / "public" / "data" / "touchline"
RES = ROOT / "pipeline" / "touchline" / "results"
FAIL_SUBS = {"INTERCEPTION", "", "CROSS-INTERCEPTION", "HEAD", "HEAD-INTERCEPTION", "CROSS", "GOAL KICK", "CLEARANCE", "HEAD-CLEARANCE"}
NAMES = ["dist", "fwd", "tx", "aty", "press", "tgt_opp", "lane_min", "lane_n", "margin"]
REACT, VMAX, VBALL = 0.7, 7.0, 15.0


def lane_stats(p, q, opp):
    seg = q - p
    L = np.linalg.norm(seg) + 1e-6
    t = np.clip(((opp - p) @ seg) / L ** 2, 0, 1)
    proj = p + t[:, None] * seg
    d = np.linalg.norm(opp - proj, axis=1)
    pts = p + np.linspace(0.1, 1, 10)[:, None] * seg
    tb = np.linalg.norm(pts - p, axis=1) / VBALL
    to = REACT + np.linalg.norm(opp[None] - pts[:, None], axis=2).min(1) / VMAX
    return d.min() if len(d) else 30.0, int((d < 2.5).sum()), float((to - tb).min()) if len(opp) else 3.0


def features(passer_xy, target_xy, mates, opp):
    dist = np.linalg.norm(target_xy - passer_xy)
    lane_min, lane_n, margin = lane_stats(passer_xy, target_xy, opp)
    press = np.linalg.norm(opp - passer_xy, axis=1).min() if len(opp) else 30
    tgt_opp = np.linalg.norm(opp - target_xy, axis=1).min() if len(opp) else 30
    return [dist, target_xy[0] - passer_xy[0], target_xy[0], abs(target_xy[1]), min(press, 30), min(tgt_opp, 30), min(lane_min, 30), lane_n, np.clip(margin, -3, 5)]


def build(g):
    z = dict(np.load(PROC / f"g{g}.npz"))
    players = json.loads((PROC / f"g{g}_players.json").read_text())
    events = json.loads((PROC / f"g{g}_events.json").read_text())
    meta = json.loads((OUT / f"g{g}" / "meta.json").read_text())
    ids = [p["id"] for p in players]
    team = np.array([p["team"] for p in players])
    frame0 = int(z["frame"][0])
    X, y, match = [], [], []
    for e in events:
        kind = e["type"]
        if kind == "PASS":
            lab = 1
        elif kind == "BALL LOST" and e["sub"] in FAIL_SUBS:
            lab = 0
        else:
            continue
        if not e["from"] or e["from"] not in ids:
            continue
        f = e["f0"] - frame0
        if f < 0 or f + 6 >= len(z["xy"]):
            continue
        a = ids.index(e["from"])
        side = players[a]["team"]
        d = meta["attack"][side][str(int(z["period"][f]))]
        xy = z["xy"][f] * d
        ball0, ball1 = z["ball"][f] * d, z["ball"][f + 6] * d
        pp = xy[a]
        if not np.all(np.isfinite(pp)):
            continue
        mate_idx = [i for i in range(len(ids)) if team[i] == side and i != a and np.all(np.isfinite(xy[i]))]
        opp = xy[[i for i in range(len(ids)) if team[i] != side and np.all(np.isfinite(xy[i]))]]
        if not mate_idx or len(opp) < 5:
            continue
        direction = ball1 - ball0 if np.all(np.isfinite(ball1)) and np.all(np.isfinite(ball0)) else None
        if direction is None or np.linalg.norm(direction) < 0.3:
            continue
        u = direction / np.linalg.norm(direction)
        best, bs = None, -1e9
        for i in mate_idx:
            v = xy[i] - pp
            dist = np.linalg.norm(v) + 1e-6
            cos = (v @ u) / dist
            score = cos - 0.004 * dist
            if score > bs:
                bs, best = score, i
        X.append(features(pp, xy[best], xy[mate_idx], opp))
        y.append(lab)
        if lab == 1 and e["to"] in ids:
            match.append(ids[best] == e["to"])
    return np.array(X, float), np.array(y), match


def ece(p, y, bins=10):
    edges = np.linspace(0, 1, bins + 1)
    tot = 0.0
    rows = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (p >= lo) & (p < hi if hi < 1 else p <= hi)
        if m.sum():
            tot += m.sum() / len(p) * abs(p[m].mean() - y[m].mean())
            rows.append({"lo": round(lo, 1), "hi": round(hi, 1), "n": int(m.sum()), "pred": round(float(p[m].mean()), 3), "obs": round(float(y[m].mean()), 3)})
    return tot, rows


def main():
    RES.mkdir(parents=True, exist_ok=True)
    tr = [build(g) for g in (1, 3)]
    Xtr = np.concatenate([t[0] for t in tr])
    ytr = np.concatenate([t[1] for t in tr])
    Xte, yte, match_te = build(2)
    match_all = sum((t[2] for t in tr), []) + match_te
    mu, sd = Xtr.mean(0), Xtr.std(0) + 1e-9
    Ztr, Zte = (Xtr - mu) / sd, (Xte - mu) / sd

    out = {"train_n": int(len(ytr)), "test_n": int(len(yte)), "train_rate": round(float(ytr.mean()), 3), "test_rate": round(float(yte.mean()), 3),
           "target_estimation_accuracy": round(float(np.mean(match_all)), 3), "features": NAMES, "models": {}}

    def report(name, p):
        p = np.clip(p, 1e-4, 1 - 1e-4)
        e, rows = ece(p, yte)
        out["models"][name] = {"auc": round(float(roc_auc_score(yte, p)), 3), "brier": round(float(brier_score_loss(yte, p)), 4),
                               "logloss": round(float(log_loss(yte, p)), 4), "ece": round(float(e), 4), "reliability": rows}

    report("base rate", np.full(len(yte), ytr.mean()))
    lr_d = LogisticRegression().fit(Ztr[:, :1], ytr)
    report("distance only", lr_d.predict_proba(Zte[:, :1])[:, 1])
    lr_m = LogisticRegression().fit(Ztr[:, [8]], ytr)
    report("physics margin only", lr_m.predict_proba(Zte[:, [8]])[:, 1])
    lr = LogisticRegression(C=1.0, max_iter=2000).fit(Ztr, ytr)
    report("logistic (deployed)", lr.predict_proba(Zte)[:, 1])
    gb = HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=300, random_state=0).fit(Xtr, ytr)
    report("gradient boosting", gb.predict_proba(Xte)[:, 1])
    out["coefficients"] = {n: round(float(c), 3) for n, c in zip(NAMES, lr.coef_[0])}

    (OUT / "pass_model.json").write_text(json.dumps({
        "schema": "touchline.passmodel/v1", "features": NAMES, "mu": mu.round(5).tolist(), "sd": sd.round(5).tolist(),
        "w": lr.coef_[0].round(5).tolist(), "b": round(float(lr.intercept_[0]), 5),
        "physics": {"reaction": REACT, "vmax": VMAX, "vball": VBALL}, "trainedOn": ["metrica-g1", "metrica-g3"],
    }))
    (RES / "pass.json").write_text(json.dumps(out, indent=1))
    print(json.dumps({k: {m: v[m] for m in ("auc", "brier", "ece")} for k, v in out["models"].items()}, indent=1))
    print("n train/test", out["train_n"], out["test_n"], "target est acc", out["target_estimation_accuracy"])


if __name__ == "__main__":
    main()
