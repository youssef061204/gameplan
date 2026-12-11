"""
GamePlan — Stage 2: Model.

Reads compact match summaries from pipeline/cache/matches and produces the
JSON consumed by the web app in data/:

  data/summary.json        styles, matchup matrix, teams, model, playbooks
  data/teams/<id>.json     per-team deep dive

ML components
  * Tactical style discovery   KMeans over standardized per-match style vectors
  * Strength model             Elo ratings + expected-points model -> residuals
  * Matchup matrix             strength-adjusted style-vs-style edges (shrunk)
  * GamePlan model             multinomial logistic regression
                               P(W/D/L | Elo diff, home, our style, their style, style x style)
  * Pre-match predictor test   time-split evaluation: Elo-only vs Elo + rolling tactical profile
  * Playbook mining            KMeans over arc-length-resampled shot-ending possession chains
  * Tactical DNA               PCA map + cosine "tactical twins"
"""
from __future__ import annotations

import json
import math
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LinearRegression, LogisticRegression
from sklearn.metrics import accuracy_score, log_loss, silhouette_score
from sklearn.model_selection import StratifiedKFold
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent
MATCH_DIR = ROOT / "cache" / "matches"
OUT = ROOT.parent / "public" / "data"
RNG = 7

STYLE_FEATURES = [
    "possession", "directness", "long_ball_pct", "passes_per_possession", "cross_rate",
    "width", "through_ball_rate", "switch_rate", "ppda", "press_height", "pressing_intensity",
    "def_line_height", "high_turnovers", "field_tilt", "dribble_rate", "gk_short",
    "counter_shot_share",
]
FEATURE_LABELS = {
    "possession": "Possession", "directness": "Directness", "long_ball_pct": "Long balls",
    "passes_per_possession": "Pass chains", "cross_rate": "Crossing", "width": "Width",
    "through_ball_rate": "Through balls", "switch_rate": "Switches of play", "ppda": "PPDA (passivity)",
    "press_height": "Press height", "pressing_intensity": "Pressing intensity",
    "def_line_height": "Defensive line height", "high_turnovers": "High turnovers",
    "field_tilt": "Field tilt", "dribble_rate": "Dribbling", "gk_short": "Short goal kicks",
    "counter_shot_share": "Counter-attack shots",
}

# Archetype templates: signed weights over standardized features.
ARCHETYPES = {
    "Positional Possession": {"possession": 1, "passes_per_possession": 1, "pass_accuracy": 0, "field_tilt": 1,
                              "long_ball_pct": -1, "gk_short": 0.6, "directness": -0.6},
    "High Press & Siege": {"press_height": 1, "pressing_intensity": 1, "ppda": -1, "high_turnovers": 1,
                              "def_line_height": 0.7},
    "Low-Block Counter": {"possession": -1, "def_line_height": -1, "counter_shot_share": 1, "press_height": -0.8,
                          "ppda": 0.8, "field_tilt": -0.6},
    "Direct Long Ball": {"long_ball_pct": 1, "directness": 1, "passes_per_possession": -0.8, "gk_short": -0.8,
                         "pass_accuracy": 0},
    "Wing Play & Crosses": {"cross_rate": 1, "width": 1, "through_ball_rate": -0.3},
    "Mid-Block Control": {"ppda": 0.3, "press_height": -0.2, "possession": 0.2, "pressing_intensity": -0.3,
                          "high_turnovers": -0.3},
    "Vertical Transition": {"directness": 1, "through_ball_rate": 1, "dribble_rate": 0.6, "counter_shot_share": 0.6},
    "Passive Deep Block": {"ppda": 1, "pressing_intensity": -1, "press_height": -1, "possession": -0.5,
                           "high_turnovers": -0.8},
    "Wide Switching Play": {"switch_rate": 1, "width": 0.6, "passes_per_possession": 0.5, "directness": -0.3},
}
STYLE_COLORS = ["#22d3ee", "#f472b6", "#a3e635", "#fbbf24", "#a78bfa", "#fb7185", "#34d399", "#60a5fa"]
N_STYLES = 7
N_PATTERNS = 14
MIN_TEAM_MATCHES = 10


def load_matches():
    ms = []
    for p in sorted(MATCH_DIR.glob("*.json")):
        ms.append(json.loads(p.read_text(encoding="utf-8")))
    ms.sort(key=lambda m: (m["date"], m["match_id"]))
    return ms


def points(gf, ga):
    return 3 if gf > ga else (1 if gf == ga else 0)


def result_class(gf, ga):
    return 2 if gf > ga else (1 if gf == ga else 0)  # 0 loss, 1 draw, 2 win


# ---------------------------------------------------------------- Elo
def compute_elo(matches, k=20, home_adv=60):
    elo = defaultdict(lambda: 1500.0)
    pre = {}
    for m in matches:
        h, a = m["home"]["id"], m["away"]["id"]
        rh, ra = elo[h], elo[a]
        pre[m["match_id"]] = (rh, ra)
        exp_h = 1 / (1 + 10 ** ((ra - rh - home_adv) / 400))
        gd = m["home"]["score"] - m["away"]["score"]
        s = 1.0 if gd > 0 else (0.5 if gd == 0 else 0.0)
        mult = 1.0 if abs(gd) <= 1 else (1.5 if abs(gd) == 2 else (11 + abs(gd)) / 8)
        delta = k * mult * (s - exp_h)
        elo[h] += delta
        elo[a] -= delta
    return dict(elo), pre


# ---------------------------------------------------------------- rows
def build_rows(matches, pre_elo):
    rows = []
    for m in matches:
        for side, other in (("home", "away"), ("away", "home")):
            t, o = m[side], m[other]
            td = m["teams"][str(t["id"])]
            od = m["teams"][str(o["id"])]
            eh, ea = pre_elo[m["match_id"]]
            et, eo = (eh, ea) if side == "home" else (ea, eh)
            rows.append({
                "match_id": m["match_id"], "date": m["date"], "comp": m["competition"],
                "team": t["id"], "team_name": t["name"], "opp": o["id"], "opp_name": o["name"],
                "home": 1 if side == "home" else 0, "gf": t["score"], "ga": o["score"],
                "pts": points(t["score"], o["score"]), "res": result_class(t["score"], o["score"]),
                "elo": et, "opp_elo": eo, "f": td["features"], "of": od["features"],
                "formation": td.get("formation"), "opp_formation": od.get("formation"),
            })
    return rows


def style_matrix(rows):
    X = np.array([[r["f"][k] for k in STYLE_FEATURES] for r in rows], dtype=float)
    ppda_i = STYLE_FEATURES.index("ppda")
    X[:, ppda_i] = np.log1p(X[:, ppda_i])
    return X


def name_styles(centroids_z):
    """Assign unique archetype names to cluster centroids via Hungarian matching."""
    names = list(ARCHETYPES)
    score = np.zeros((len(centroids_z), len(names)))
    for i, c in enumerate(centroids_z):
        cz = dict(zip(STYLE_FEATURES, c))
        for j, n in enumerate(names):
            w = ARCHETYPES[n]
            norm = math.sqrt(sum(v * v for v in w.values())) or 1
            score[i, j] = sum(cz.get(f, 0) * v for f, v in w.items()) / norm
    ri, ci = linear_sum_assignment(-score)
    out = [None] * len(centroids_z)
    for i, j in zip(ri, ci):
        out[i] = names[j]
    return out


def traits(cz):
    order = np.argsort(-np.abs(cz))
    res = []
    for i in order[:4]:
        f = STYLE_FEATURES[i]
        v = float(cz[i])
        if abs(v) < 0.25:
            continue
        label = FEATURE_LABELS[f]
        if f == "ppda":
            res.append({"label": "Pressing", "dir": "low" if v > 0 else "high", "z": round(-v, 2)})
        else:
            res.append({"label": label, "dir": "high" if v > 0 else "low", "z": round(v, 2)})
    return res


# ---------------------------------------------------------------- playbooks
def resample(path, n=8):
    p = np.array(path, dtype=float)
    if len(p) == 1:
        return np.repeat(p, n, axis=0)
    seg = np.sqrt(((p[1:] - p[:-1]) ** 2).sum(1))
    cum = np.concatenate([[0], np.cumsum(seg)])
    if cum[-1] == 0:
        return np.repeat(p[:1], n, axis=0)
    t = np.linspace(0, cum[-1], n)
    return np.stack([np.interp(t, cum, p[:, 0]), np.interp(t, cum, p[:, 1])], 1)


def lane(y):
    return "left" if y < 26.7 else ("right" if y > 53.3 else "central")


def name_pattern(cent, pats, n_pts):
    top_pat, share = pats.most_common(1)[0] if pats else ("", 0)
    total = sum(pats.values()) or 1
    if top_pat == "From Corner" and share / total > 0.5:
        return f"Corner routine ({lane(cent[0][1])} side)" if lane(cent[0][1]) != "central" else "Corner routine"
    if top_pat == "From Free Kick" and share / total > 0.5:
        return "Free-kick delivery"
    if top_pat == "From Throw In" and share / total > 0.4:
        return f"Throw-in launch ({lane(cent[0][1])})"
    sx = cent[0][0]
    origin = "Build from the back" if sx < 40 else ("Midfield launch" if sx < 80 else "Final-third start")
    if top_pat == "From Counter" and share / total > 0.35:
        origin = "Counter-attack"
    if lane(cent[0][1]) != "central":
        origin += f" ({lane(cent[0][1])})"
    mid = cent[2:7]
    wide = [p for p in mid if (p[1] < 18 or p[1] > 62) and p[0] > 85]
    end_lane = lane(cent[-1][1])
    if wide and end_lane == "central":
        side = "left" if wide[0][1] < 40 else "right"
        finish = f"{side} wing → cross/cut-back"
    else:
        route = lane(float(np.mean([p[1] for p in mid])))
        dist = sum(math.dist(cent[i], cent[i + 1]) for i in range(len(cent) - 1))
        tempo = "quick attack" if (dist < 30 or n_pts <= 6) else ("combination" if n_pts <= 10 else "sustained build")
        finish = f"{route} channel {tempo}"
    return f"{origin} · {finish}"


def mine_playbooks(matches):
    chains, owner, concede = [], [], []
    for m in matches:
        ids = [m["home"]["id"], m["away"]["id"]]
        for tid in ids:
            opp = ids[1] if tid == ids[0] else ids[0]
            for c in m["teams"][str(tid)]["chains"]:
                chains.append(c)
                owner.append(tid)
                concede.append(opp)
    V = np.array([np.concatenate([resample(c["p"]).ravel(), [min(len(c["p"]), 14) * 2.0]]) for c in chains])
    km = KMeans(n_clusters=N_PATTERNS, n_init=10, random_state=RNG).fit(V)
    labels = km.labels_
    patterns = []
    for k in range(N_PATTERNS):
        idx = np.where(labels == k)[0]
        cent = km.cluster_centers_[k][:16].reshape(8, 2)
        pats = Counter(chains[i]["pat"] for i in idx)
        n_pts = float(np.median([len(chains[i]["p"]) for i in idx]))
        xg = np.array([chains[i]["xg"] for i in idx])
        goals = np.array([chains[i]["g"] for i in idx])
        # example real chain closest to the centroid
        d = ((V[idx] - km.cluster_centers_[k]) ** 2).sum(1)
        ex = chains[idx[int(np.argmin(d))]]["p"]
        patterns.append({
            "id": k, "name": name_pattern(cent.tolist(), pats, n_pts),
            "count": int(len(idx)), "xg_per_shot": round(float(xg.mean()), 3),
            "goal_rate": round(float(goals.mean()), 3), "median_actions": n_pts,
            "path": [[round(x, 1), round(y, 1)] for x, y in cent.tolist()], "example": ex,
            "play_patterns": {p: c for p, c in pats.most_common(4)},
        })
    # disambiguate duplicate names
    seen = Counter(p["name"] for p in patterns)
    idxs = Counter()
    for p in patterns:
        if seen[p["name"]] > 1:
            idxs[p["name"]] += 1
            p["name"] = f"{p['name']} ({'ABCDEFG'[idxs[p['name']] - 1]})"
    return patterns, labels, chains, owner, concede



# ---------------------------------------------------------------- players
def role_group(pos):
    if not pos:
        return "MID"
    if pos == "Goalkeeper":
        return "GK"
    if "Center Back" in pos:
        return "CB"
    if "Back" in pos:
        return "FB"
    if "Forward" in pos or "Striker" in pos:
        return "FWD"
    if "Wing" in pos or "Attacking" in pos or pos in ("Left Midfield", "Right Midfield"):
        return "ATT"
    return "MID"


ROLE_WEIGHTS = {
    "GK": {"SAV": 0.6, "PAS": 0.25, "SWE": 0.15},
    "CB": {"DEF": 0.55, "PAS": 0.25, "PRS": 0.1, "CRE": 0.05, "DRI": 0.05},
    "FB": {"DEF": 0.35, "CRE": 0.2, "PAS": 0.2, "PRS": 0.15, "DRI": 0.1},
    "MID": {"PAS": 0.3, "DEF": 0.25, "CRE": 0.2, "PRS": 0.15, "DRI": 0.1},
    "ATT": {"CRE": 0.3, "DRI": 0.25, "SHO": 0.25, "PAS": 0.1, "PRS": 0.1},
    "FWD": {"SHO": 0.6, "CRE": 0.15, "DRI": 0.15, "PRS": 0.05, "PAS": 0.05},
}


def compute_players(matches, teams_ok):
    tot = defaultdict(lambda: defaultdict(Counter))  # team -> pid -> stats
    pos_min = defaultdict(lambda: defaultdict(Counter))
    names = {}
    xi_counts = defaultdict(lambda: defaultdict(Counter))  # team -> formation -> (pos,pid)
    form_n = defaultdict(Counter)
    templates = defaultdict(lambda: defaultdict(Counter))  # team -> formation -> frozenset(positions)
    for m in matches:
        names.update(m.get("names", {}))
        for tid, td in m["teams"].items():
            tid = int(tid)
            for p in td.get("players", []):
                c = tot[tid][p["id"]]
                for k, v in p.items():
                    if k in ("id", "pos"):
                        continue
                    c[k] += v
                c["apps"] += 1
                if p.get("pos"):
                    pos_min[tid][p["id"]][p["pos"]] += max(p["min"], 1)
            f = td.get("formation")
            if f and td.get("lineup"):
                form_n[tid][f] += 1
                templates[tid][f][frozenset(sl["pos"] for sl in td["lineup"])] += 1
                for sl in td["lineup"]:
                    xi_counts[tid][f][(sl["pos"], sl["id"])] += 1

    rows = []
    for tid in teams_ok:
        for pid, c in tot[tid].items():
            if c["min"] < 90:
                continue
            pos = pos_min[tid][pid].most_common(1)[0][0] if pos_min[tid][pid] else None
            g = role_group(pos)
            p90 = lambda k: c[k] * 90 / c["min"]
            rows.append({
                "team": tid, "id": pid, "pos": pos, "group": g, "c": c,
                "m": {
                    "SHO": 0.7 * p90("xg") + 0.03 * p90("shots"),
                    "CRE": p90("key_passes") + 0.5 * p90("box_passes"),
                    "PAS": (c["passes_ok"] / c["passes"] if c["passes"] else 0) * 2 + 0.05 * p90("prog_passes") + 0.01 * p90("passes"),
                    "DRI": p90("dribbles") + 0.4 * p90("prog_carries"),
                    "DEF": p90("tackles") + p90("interceptions") + 0.5 * p90("blocks") + 0.3 * p90("clearances") + 0.3 * p90("recoveries"),
                    "PRS": p90("pressures"),
                    "SAV": (c["saves"] / (c["saves"] + c["conceded"])) if (c["saves"] + c["conceded"]) else 0.6,
                    "SWE": p90("recoveries") + p90("clearances"),
                },
            })
    # percentile within role group, reference = players with >= 450 minutes
    for g in ROLE_WEIGHTS:
        ref = [r for r in rows if r["group"] == g and r["c"]["min"] >= 450]
        for r in (r for r in rows if r["group"] == g):
            attrs = {}
            for k in ROLE_WEIGHTS[g] if g == "GK" else ("SHO", "CRE", "PAS", "DRI", "DEF", "PRS"):
                vals = np.array([x["m"][k] for x in ref]) if ref else np.array([0.0])
                pc = float((vals < r["m"][k]).mean())
                attrs[k] = int(round(42 + pc * 53))
            r["attrs"] = attrs
            ovr = sum(attrs.get(k, 50) * w for k, w in ROLE_WEIGHTS[g].items())
            if g in ("ATT", "FWD"):  # attackers are rated on their best-fitting attacking profile
                ovr = max(ovr, *(sum(attrs.get(k, 50) * w for k, w in ROLE_WEIGHTS[r].items()) for r in ("ATT", "FWD")))
            # reliability: pull low-minute players toward 60
            rel = min(r["c"]["min"] / 900, 1)
            r["ovr"] = int(round(60 + (ovr - 60) * rel))

    out = {}
    for tid in teams_ok:
        plist = []
        for r in sorted((r for r in rows if r["team"] == tid), key=lambda r: -r["c"]["min"]):
            c = r["c"]
            plist.append({
                "id": r["id"], "name": names.get(str(r["id"]), str(r["id"])), "pos": r["pos"], "group": r["group"],
                "min": int(c["min"]), "apps": int(c["apps"]), "starts": int(c["start"]),
                "goals": int(c["goals"]), "assists": int(c["assists"]), "xg": round(float(c["xg"]), 2),
                "key_passes": int(c["key_passes"]), "dribbles": int(c["dribbles"]),
                "tackles_int": int(c["tackles"] + c["interceptions"]), "pressures": int(c["pressures"]),
                "pass_pct": round(c["passes_ok"] / c["passes"], 3) if c["passes"] else None,
                "attrs": r["attrs"], "ovr": r["ovr"],
            })
        xi = None
        if form_n[tid]:
            f = form_n[tid].most_common(1)[0][0]
            allowed = templates[tid][f].most_common(1)[0][0]
            used_p, used_s, slots = set(), set(), []
            for (pos, pid), cnt in xi_counts[tid][f].most_common():
                if pos not in allowed or pos in used_s or pid in used_p:
                    continue
                if not any(p["id"] == pid for p in plist):
                    continue
                used_s.add(pos)
                used_p.add(pid)
                slots.append({"pos": pos, "id": pid, "starts": cnt})
            xi = {"formation": f, "matches": form_n[tid][f], "slots": slots}
        out[tid] = {"players": plist, "xi": xi}
    return out

# ---------------------------------------------------------------- main
def main():
    OUT.mkdir(exist_ok=True)
    (OUT / "teams").mkdir(exist_ok=True)
    matches = load_matches()
    match_index = {m["match_id"]: m for m in matches}
    print(f"loaded {len(matches)} matches")
    final_elo, pre_elo = compute_elo(matches)
    rows = build_rows(matches, pre_elo)
    n = len(rows)

    # ---------------- style discovery
    X = style_matrix(rows)
    scaler = StandardScaler().fit(X)
    Z = scaler.transform(X)
    sil = {}
    for k in range(4, 10):
        lab = KMeans(n_clusters=k, n_init=10, random_state=RNG).fit_predict(Z)
        sil[k] = float(silhouette_score(Z, lab, sample_size=min(4000, n), random_state=RNG))
    km = KMeans(n_clusters=N_STYLES, n_init=25, random_state=RNG).fit(Z)
    style = km.labels_
    names = name_styles(km.cluster_centers_)
    # order styles by possession for a stable, readable layout
    poss_i = STYLE_FEATURES.index("possession")
    order = list(np.argsort(-km.cluster_centers_[:, poss_i]))
    remap = {old: new for new, old in enumerate(order)}
    style = np.array([remap[s] for s in style])
    cent = km.cluster_centers_[order]
    names = [names[o] for o in order]
    for i, r in enumerate(rows):
        r["style"] = int(style[i])
    # opponent style lookup
    by_key = {(r["match_id"], r["team"]): r for r in rows}
    for r in rows:
        r["opp_style"] = by_key[(r["match_id"], r["opp"])]["style"]

    # ---------------- strength-adjusted expectations
    team_xgd = defaultdict(list)
    for r in rows:
        team_xgd[r["team"]].append(r["f"]["xg"] - r["f"]["xga"])
    strength = {t: float(np.mean(v)) for t, v in team_xgd.items()}
    S = np.array([[strength[r["team"]] - strength[r["opp"]], r["home"]] for r in rows])
    xgd = np.array([r["f"]["xg"] - r["f"]["xga"] for r in rows])
    lin = LinearRegression().fit(S, xgd)
    xgd_resid = xgd - lin.predict(S)
    ylab = np.array([r["res"] for r in rows])
    E = np.array([[(r["elo"] - r["opp_elo"]) / 100, r["home"]] for r in rows])
    pts_model = LogisticRegression(max_iter=2000).fit(E, ylab)
    exp_pts = pts_model.predict_proba(E) @ np.array([0, 1, 3])
    pts_arr = np.array([r["pts"] for r in rows])
    pts_resid = pts_arr - exp_pts
    for i, r in enumerate(rows):
        r["xgd_resid"] = float(xgd_resid[i])
        r["pts_resid"] = float(pts_resid[i])

    # ---------------- matchup matrix (shrunk toward 0)
    K0 = 15.0
    matrix = []
    for a in range(N_STYLES):
        row_out = []
        for b in range(N_STYLES):
            sel = [i for i, r in enumerate(rows) if r["style"] == a and r["opp_style"] == b]
            if not sel:
                row_out.append({"n": 0})
                continue
            s = np.array(sel)
            nn = len(s)
            shrink = nn / (nn + K0)
            res = ylab[s]
            row_out.append({
                "n": nn,
                "win": round(float((res == 2).mean()), 3), "draw": round(float((res == 1).mean()), 3),
                "loss": round(float((res == 0).mean()), 3),
                "ppg": round(float(pts_arr[s].mean()), 3),
                "xgd": round(float(xgd[s].mean()), 3),
                "adj_xgd": round(float(xgd_resid[s].mean() * shrink), 3),
                "adj_pts": round(float(pts_resid[s].mean() * shrink), 3),
                "se_pts": round(float(pts_resid[s].std(ddof=1) / math.sqrt(nn)) if nn > 1 else 1.0, 3),
            })
        matrix.append(row_out)

    # counter-tactics: for each opponent style, our styles ranked by adjusted points edge
    counters = []
    for b in range(N_STYLES):
        ranked = sorted(
            [(a, matrix[a][b]) for a in range(N_STYLES) if matrix[a][b].get("n", 0) >= 10],
            key=lambda t: -t[1]["adj_pts"],
        )
        counters.append({"vs": b, "ranking": [{"style": a, **c} for a, c in ranked]})

    # ---------------- GamePlan model: P(result | elo diff, home, style pair)
    def gp_features(elo_diff, home, sa, sb):
        v = np.zeros(2 + N_STYLES * 2 + N_STYLES * N_STYLES)
        v[0] = elo_diff / 100
        v[1] = home
        v[2 + sa] = 1
        v[2 + N_STYLES + sb] = 1
        v[2 + 2 * N_STYLES + sa * N_STYLES + sb] = 1
        return v

    GX = np.array([gp_features(r["elo"] - r["opp_elo"], r["home"], r["style"], r["opp_style"]) for r in rows])
    # CV to pick regularization + measure lift over Elo-only (grouped by match to avoid leakage)
    match_ids = np.array([r["match_id"] for r in rows])
    uniq = np.unique(match_ids)
    rng = np.random.default_rng(RNG)
    fold_of = dict(zip(uniq, rng.integers(0, 5, len(uniq))))
    folds = np.array([fold_of[m] for m in match_ids])

    def cv_logloss(Xm, C):
        losses, accs = [], []
        for f in range(5):
            tr, te = folds != f, folds == f
            mdl = LogisticRegression(C=C, max_iter=4000).fit(Xm[tr], ylab[tr])
            p = mdl.predict_proba(Xm[te])
            losses.append(log_loss(ylab[te], p, labels=[0, 1, 2]))
            accs.append(accuracy_score(ylab[te], p.argmax(1)))
        return float(np.mean(losses)), float(np.mean(accs))

    best_C, best = None, (9, 0)
    for C in (0.03, 0.1, 0.3, 1.0):
        ll = cv_logloss(GX, C)
        if ll[0] < best[0]:
            best_C, best = C, ll
    elo_only = cv_logloss(GX[:, :2], 1.0)
    base_rate = np.bincount(ylab, minlength=3) / len(ylab)
    gp = LogisticRegression(C=best_C, max_iter=4000).fit(GX, ylab)
    print(f"GamePlan model C={best_C} logloss={best[0]:.4f} acc={best[1]:.3f} | elo-only {elo_only[0]:.4f}")

    # ---------------- pre-match predictor (no in-match info): rolling tactical profiles
    hist = defaultdict(list)
    pre_rows = []
    by_match = defaultdict(list)
    for r in rows:
        by_match[r["match_id"]].append(r)
    ordered = sorted(by_match.values(), key=lambda pr: (pr[0]["date"], pr[0]["match_id"]))
    zrow = {(r["match_id"], r["team"]): Z[i] for i, r in enumerate(rows)}
    for pair in ordered:
        for r in pair:
            ht, ho = hist[r["team"]], hist[r["opp"]]
            if len(ht) >= 5 and len(ho) >= 5:
                pt = np.mean(ht[-10:], axis=0)
                po = np.mean(ho[-10:], axis=0)
                pre_rows.append((r["date"], np.concatenate([[(r["elo"] - r["opp_elo"]) / 100, r["home"]], pt, po, pt * po]), r["res"]))
        for r in pair:
            hist[r["team"]].append(zrow[(r["match_id"], r["team"])])
    pre_rows.sort(key=lambda t: t[0])
    PX = np.array([p[1] for p in pre_rows])
    PY = np.array([p[2] for p in pre_rows])
    cut = int(len(PX) * 0.7)
    base_m = LogisticRegression(max_iter=3000).fit(PX[:cut, :2], PY[:cut])
    tac_m = LogisticRegression(C=0.05, max_iter=5000).fit(PX[:cut], PY[:cut])
    gb_m = HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=200, random_state=RNG).fit(PX[:cut], PY[:cut])
    pre_eval = {}
    for name, mdl, cols in (("Elo only", base_m, slice(0, 2)), ("Elo + tactical profile (logistic)", tac_m, slice(None)),
                            ("Elo + tactical profile (gradient boosting)", gb_m, slice(None))):
        p = mdl.predict_proba(PX[cut:, cols])
        pre_eval[name] = {"logloss": round(float(log_loss(PY[cut:], p, labels=[0, 1, 2])), 4),
                          "accuracy": round(float(accuracy_score(PY[cut:], p.argmax(1))), 4)}
    print("pre-match:", pre_eval)

    # ---------------- formations matrix
    form_counts = Counter(r["formation"] for r in rows if r["formation"])
    top_forms = [f for f, c in form_counts.most_common(8) if c >= 60]
    form_matrix = {}
    for fa in top_forms:
        form_matrix[fa] = {}
        for fb in top_forms:
            s = [i for i, r in enumerate(rows) if r["formation"] == fa and r["opp_formation"] == fb]
            if len(s) >= 8:
                s = np.array(s)
                shrink = len(s) / (len(s) + K0)
                form_matrix[fa][fb] = {"n": len(s), "ppg": round(float(pts_arr[s].mean()), 2),
                                       "adj_pts": round(float(pts_resid[s].mean() * shrink), 3)}

    # ---------------- playbooks
    patterns, plabels, chains, powner, pconcede = mine_playbooks(matches)
    league_share = np.bincount(plabels, minlength=N_PATTERNS) / len(plabels)

    # ---------------- team aggregates
    team_rows = defaultdict(list)
    for i, r in enumerate(rows):
        team_rows[r["team"]].append(i)
    teams_ok = [t for t, idx in team_rows.items() if len(idx) >= MIN_TEAM_MATCHES]
    team_name = {r["team"]: r["team_name"] for r in rows}
    team_comp = {t: Counter(rows[i]["comp"] for i in team_rows[t]).most_common(1)[0][0] for t in team_rows}

    team_mean_z = {t: Z[team_rows[t]].mean(0) for t in teams_ok}
    TM = np.array([team_mean_z[t] for t in teams_ok])
    pca = PCA(n_components=2, random_state=RNG).fit(TM)
    coords = pca.transform(TM)
    comp_loadings = []
    for c in range(2):
        load = pca.components_[c]
        top = np.argsort(-np.abs(load))[:3]
        comp_loadings.append([{"feature": FEATURE_LABELS[STYLE_FEATURES[j]], "w": round(float(load[j]), 2)} for j in top])
    norms = TM / np.linalg.norm(TM, axis=1, keepdims=True)
    sim = norms @ norms.T

    # radar axes as percentiles across eligible teams
    RADAR = [("Possession", "possession", 1), ("Pressing", "ppda", -1), ("Press height", "press_height", 1),
             ("Directness", "directness", 1), ("Width", "width", 1), ("Crossing", "cross_rate", 1),
             ("Counter threat", "counter_shot_share", 1), ("Dribbling", "dribble_rate", 1),
             ("High line", "def_line_height", 1), ("Long balls", "long_ball_pct", 1)]
    raw_team_mean = {t: {k: float(np.mean([rows[i]["f"][k] for i in team_rows[t]])) for k in rows[0]["f"]} for t in teams_ok}

    def pct(t, key, sign):
        vals = np.array([raw_team_mean[u][key] * sign for u in teams_ok])
        v = raw_team_mean[t][key] * sign
        return round(float((vals < v).mean() * 100), 1)

    # performance vs opponent style per team (shrunk)
    team_vs_style = {}
    for t in teams_ok:
        out = []
        for b in range(N_STYLES):
            s = [i for i in team_rows[t] if rows[i]["opp_style"] == b]
            if not s:
                out.append({"n": 0})
                continue
            s = np.array(s)
            shrink = len(s) / (len(s) + 6.0)
            out.append({"n": int(len(s)), "ppg": round(float(pts_arr[s].mean()), 2),
                        "adj_pts": round(float(pts_resid[s].mean() * shrink), 3),
                        "xgd": round(float(xgd[s].mean()), 2)})
        team_vs_style[t] = out

    # which teams beat which styles: leaderboard per opponent style
    style_slayers = []
    for b in range(N_STYLES):
        cands = [(t, team_vs_style[t][b]) for t in teams_ok if team_vs_style[t][b].get("n", 0) >= 4]
        cands.sort(key=lambda c: -c[1]["adj_pts"])
        style_slayers.append({
            "vs": b,
            "best": [{"team": t, "name": team_name[t], **c} for t, c in cands[:10]],
            "worst": [{"team": t, "name": team_name[t], **c} for t, c in cands[-5:][::-1]],
        })

    # playbook usage per team + what they concede
    team_pat = defaultdict(lambda: np.zeros(N_PATTERNS))
    team_pat_xg = defaultdict(lambda: np.zeros(N_PATTERNS))
    team_conc = defaultdict(lambda: np.zeros(N_PATTERNS))
    team_conc_xg = defaultdict(lambda: np.zeros(N_PATTERNS))
    for i, lab in enumerate(plabels):
        team_pat[powner[i]][lab] += 1
        team_pat_xg[powner[i]][lab] += chains[i]["xg"]
        team_conc[pconcede[i]][lab] += 1
        team_conc_xg[pconcede[i]][lab] += chains[i]["xg"]
    league_conc_xg_pm = np.zeros(N_PATTERNS)
    for t in teams_ok:
        league_conc_xg_pm += team_conc_xg[t] / len(team_rows[t])
    league_conc_xg_pm /= len(teams_ok)

    squads = compute_players(matches, teams_ok)
    team_list = []
    for j, t in enumerate(teams_ok):
        idx = team_rows[t]
        rs = [rows[i] for i in idx]
        sd = Counter(r["style"] for r in rs)
        n_t = len(rs)
        w = sum(1 for r in rs if r["res"] == 2)
        d = sum(1 for r in rs if r["res"] == 1)
        twins = [int(k) for k in np.argsort(-sim[j]) if k != j][:5]
        rec = {
            "id": t, "name": team_name[t], "comp": team_comp[t], "matches": n_t,
            "w": w, "d": d, "l": n_t - w - d, "ppg": round(float(np.mean([r["pts"] for r in rs])), 2),
            "gf": sum(r["gf"] for r in rs), "ga": sum(r["ga"] for r in rs),
            "xg": round(float(np.mean([r["f"]["xg"] for r in rs])), 2),
            "xga": round(float(np.mean([r["f"]["xga"] for r in rs])), 2),
            "elo": round(final_elo[t], 1),
            "style_dist": [sd.get(s, 0) for s in range(N_STYLES)],
            "primary_style": int(sd.most_common(1)[0][0]),
            "pca": [round(float(coords[j][0]), 3), round(float(coords[j][1]), 3)],
            "radar": [pct(t, key, sign) for _, key, sign in RADAR],
            "twins": [{"id": teams_ok[k], "name": team_name[teams_ok[k]], "sim": round(float(sim[j][k]), 3)} for k in twins],
            "formation": Counter(r["formation"] for r in rs if r["formation"]).most_common(1)[0][0] if any(r["formation"] for r in rs) else None,
        }
        team_list.append(rec)

        # ------------- per-team deep dive file
        heat = {k: np.zeros(96) for k in ("touch", "defend", "press")}
        nodes = defaultdict(lambda: [0.0, 0.0, 0])
        edges = Counter()
        shots = []
        timeline = []
        for r in rs:
            m = match_index[r["match_id"]]
            td = m["teams"][str(t)]
            for k in heat:
                heat[k] += np.array(td["heat"][k])
            for pos, (x, y, c) in td["network"]["nodes"].items():
                nd = nodes[pos]
                nd[0] += x * c
                nd[1] += y * c
                nd[2] += c
            for a, b2, c in td["network"]["edges"]:
                edges[(a, b2)] += c
            shots.extend(td["shots"])
            timeline.append({"match_id": r["match_id"], "date": r["date"], "opp": r["opp_name"], "opp_id": r["opp"], "home": r["home"],
                             "gf": r["gf"], "ga": r["ga"], "style": r["style"], "opp_style": r["opp_style"],
                             "xg": round(r["f"]["xg"], 2), "xga": round(r["f"]["xga"], 2),
                             "formation": r["formation"], "possession": round(r["f"]["possession"], 3)})
        top_nodes = sorted(nodes.items(), key=lambda kv: -kv[1][2])[:11]
        keep = {k for k, _ in top_nodes}
        net = {
            "nodes": [{"pos": k, "x": round(v[0] / v[2], 1), "y": round(v[1] / v[2], 1), "n": v[2]} for k, v in top_nodes],
            "edges": [{"a": a, "b": b2, "n": c} for (a, b2), c in edges.most_common() if a in keep and b2 in keep][:40],
        }
        pat_share = team_pat[t] / max(team_pat[t].sum(), 1)
        playbook = []
        for k in range(N_PATTERNS):
            cnt = int(team_pat[t][k])
            playbook.append({"pattern": k, "count": cnt, "share": round(float(pat_share[k]), 3),
                             "lift": round(float(pat_share[k] / league_share[k]), 2) if league_share[k] else 0,
                             "xg": round(float(team_pat_xg[t][k]), 2)})
        conc_pm = team_conc_xg[t] / n_t
        weakness = []
        for k in range(N_PATTERNS):
            weakness.append({"pattern": k, "conceded": int(team_conc[t][k]),
                             "xg_pm": round(float(conc_pm[k]), 3),
                             "vs_league": round(float(conc_pm[k] - league_conc_xg_pm[k]), 3)})
        mean_f = raw_team_mean[t]
        detail = {
            **rec,
            "features": {k: round(v, 3) for k, v in mean_f.items()},
            "style_z": [round(float(v), 2) for v in team_mean_z[t]],
            "vs_style": team_vs_style[t],
            "heat": {k: [int(v) for v in arr] for k, arr in heat.items()},
            "network": net,
            "shots": shots,
            "timeline": timeline,
            "playbook": playbook,
            "weakness": weakness,
            "formations": dict(Counter(r["formation"] for r in rs if r["formation"]).most_common(5)),
            "players": squads[t]["players"],
            "xi": squads[t]["xi"],
        }
        (OUT / "teams" / f"{t}.json").write_text(json.dumps(detail, separators=(",", ":")), encoding="utf-8")

    style_meta = []
    for s in range(N_STYLES):
        sel = style == s
        raw_c = scaler.inverse_transform(cent[s:s + 1])[0]
        raw = dict(zip(STYLE_FEATURES, raw_c))
        raw["ppda"] = math.expm1(raw["ppda"])
        top_teams = Counter(rows[i]["team"] for i in np.where(sel)[0])
        style_meta.append({
            "id": s, "name": names[s], "color": STYLE_COLORS[s], "count": int(sel.sum()),
            "share": round(float(sel.mean()), 3),
            "ppg": round(float(pts_arr[sel].mean()), 2),
            "adj_pts": round(float(pts_resid[sel].mean()), 3),
            "xgd": round(float(xgd[sel].mean()), 2),
            "traits": traits(cent[s]),
            "z": [round(float(v), 2) for v in cent[s]],
            "raw": {k: round(float(v), 3) for k, v in raw.items()},
            "exemplars": [{"id": t, "name": team_name[t], "n": c} for t, c in top_teams.most_common(6)],
        })

    summary = {
        "meta": {
            "matches": len(matches), "team_matches": n, "teams": len(teams_ok),
            "competitions": sorted({m["competition"] for m in matches}),
            "season": "2015/16", "chains": len(chains),
            "source": "StatsBomb Open Data",
        },
        "features": [{"key": k, "label": FEATURE_LABELS[k]} for k in STYLE_FEATURES],
        "radar_axes": [a for a, _, _ in RADAR],
        "styles": style_meta,
        "silhouette": {str(k): round(v, 3) for k, v in sil.items()},
        "matrix": matrix,
        "counters": counters,
        "slayers": style_slayers,
        "formations": {"list": top_forms, "matrix": form_matrix},
        "teams": sorted(team_list, key=lambda r: (r["comp"], -r["ppg"])),
        "pca": {"explained": [round(float(v), 3) for v in pca.explained_variance_ratio_], "loadings": comp_loadings},
        "patterns": patterns,
        "style_model": {
            "features": STYLE_FEATURES,
            "log1p": ["ppda"],
            "per90": ["high_turnovers", "dribble_rate"],
            "mean": [round(float(v), 6) for v in scaler.mean_],
            "scale": [round(float(v), 6) for v in scaler.scale_],
            "centroids": [[round(float(v), 5) for v in c] for c in cent],
        },
        "model": {
            "classes": ["loss", "draw", "win"],
            "n_styles": N_STYLES,
            "coef": [[round(float(v), 5) for v in row] for row in gp.coef_],
            "intercept": [round(float(v), 5) for v in gp.intercept_],
            "C": best_C,
            "cv": {"logloss": round(best[0], 4), "accuracy": round(best[1], 4)},
            "elo_only_cv": {"logloss": round(elo_only[0], 4), "accuracy": round(elo_only[1], 4)},
            "base_rate": [round(float(v), 3) for v in base_rate],
            "prematch": pre_eval, "prematch_n_test": int(len(PX) - cut),
        },
    }
    match_list = [{
        "id": m["match_id"], "date": m["date"], "comp": m["competition"],
        "home": m["home"]["name"], "away": m["away"]["name"], "hid": m["home"]["id"], "aid": m["away"]["id"],
        "hs": m["home"]["score"], "as": m["away"]["score"],
    } for m in sorted(matches, key=lambda m: (m["date"], m["match_id"]), reverse=True)]
    (OUT / "matches.json").write_text(json.dumps(match_list, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    (OUT / "summary.json").write_text(json.dumps(summary, separators=(",", ":")), encoding="utf-8")
    print("styles:", [(s["name"], s["count"], s["adj_pts"]) for s in style_meta])
    print("patterns:", [(p["name"], p["count"]) for p in patterns])
    print(f"wrote {len(teams_ok)} team files")


if __name__ == "__main__":
    main()
