"""TOUCHLINE trajectory forecasting: baselines vs learned multi-modal models.

Split (frozen before any tuning, written to results): train = Metrica games 1 and 3,
validation = last 15 % of game 3 (early stopping / calibration only), test = game 2 (held out).

Models
  CP      constant position
  CV      constant velocity (0.4 s finite difference)
  KF      constant-velocity Kalman filter over the 1.4 s history (noise fitted on train)
  DCV     damped constant velocity (per-horizon decay fitted on train)
  MLP-K   per-agent MLP with social context, K = 6 trajectory modes (deployed in the browser)
  GRU-K   GRU history encoder + the same context, K = 6
  TRF-K   multi-agent transformer: every player + ball is a token, 2 attention layers, K = 6

Metrics on the test match: ADE / FDE at 1, 2, 3, 5 s for players and ball, both for the
most likely mode (top-1) and best-of-K (minADE_K, the standard multi-modal metric),
coverage of calibrated 50 % / 90 % confidence circles, and CPU latency.

Usage: python pipeline/touchline/train_forecast.py
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).parent))
from features import DT, FEAT_DIM, H, HORIZONS, T, agent_features  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PROC = ROOT / "pipeline" / "touchline_cache" / "proc"
OUT = ROOT / "public" / "data" / "touchline"
RES = ROOT / "pipeline" / "touchline" / "results"
K = 6
SEED = 7
DEV = "cuda" if torch.cuda.is_available() else "cpu"
torch.manual_seed(SEED)
np.random.seed(SEED)


def load(g):
    z = np.load(PROC / f"g{g}.npz")
    players = json.loads((PROC / f"g{g}_players.json").read_text())
    meta = json.loads((OUT / f"g{g}" / "meta.json").read_text())
    xy = np.concatenate([z["xy"], z["ball"][:, None, :]], 1).astype(np.float64)
    team = np.array([1 if p["team"] == "home" else -1 for p in players])
    return z["period"], xy, team, meta["attack"]


def frames_5hz(period, xy):
    """Yield (period, positions at 5 Hz) per half, so no sample straddles half time."""
    for p in (1, 2):
        idx = np.where(period == p)[0][::5]
        yield p, xy[idx]


def build(games, stride, part=None):
    """Per-agent samples. part=(lo, hi) keeps a fraction range of each half (used for the val split)."""
    X, Y, D, B, TOK = [], [], [], [], []
    for g in games:
        period, xy, team, attack = load(g)
        n = len(team)
        for p, P in frames_5hz(period, xy):
            L = len(P)
            lo, hi = (0, L) if part is None else (int(part[0] * L), int(part[1] * L))
            dirs = {1: attack["home"][str(p)], -1: attack["away"][str(p)]}
            for t in range(max(H - 1, lo), min(L - T, hi), stride):
                hist = P[t - H + 1: t + 1]
                fut = P[t + 1: t + 1 + T]
                for a in range(n + 1):
                    is_ball = a == n
                    if not (np.all(np.isfinite(hist[:, a])) and np.all(np.isfinite(fut[:, a]))):
                        continue
                    d = dirs[1] if is_ball else dirs[team[a]]
                    X.append(agent_features(hist, team, is_ball, a, d))
                    Y.append(((fut[:, a] - hist[-1, a]) * d).astype(np.float32))
                    D.append(hist[:, a] * d)
                    B.append(is_ball)
                TOK.append((g, p, t))
    return np.array(X), np.array(Y), np.array(D), np.array(B), TOK


def build_tokens(games, stride, part=None, max_agents=24):
    """Frame-level token sets for the multi-agent transformer, in the home team's frame."""
    S, Y, M, BALL = [], [], [], []
    for g in games:
        period, xy, team, attack = load(g)
        n = len(team)
        for p, P in frames_5hz(period, xy):
            L = len(P)
            lo, hi = (0, L) if part is None else (int(part[0] * L), int(part[1] * L))
            d = attack["home"][str(p)]
            for t in range(max(H - 1, lo), min(L - T, hi), stride):
                hist = P[t - H + 1: t + 1] * d
                fut = P[t + 1: t + 1 + T] * d
                ok_h = np.all(np.isfinite(hist), (0, 2))
                ok_f = np.all(np.isfinite(fut), (0, 2))
                act = np.where(ok_h)[0]
                if len(act) < 10 or not ok_h[n]:
                    continue
                act = act[:max_agents]
                tok = np.zeros((max_agents, 2 * (H - 1) + 2 + 2 + 3), np.float32)
                y = np.zeros((max_agents, T, 2), np.float32)
                m = np.zeros(max_agents, bool)
                bm = np.zeros(max_agents, bool)
                for j, a in enumerate(act):
                    p0 = hist[-1, a]
                    v = (hist[-1, a] - hist[-3, a]) / (2 * DT)
                    oh = [0, 0, 1] if a == n else ([1, 0, 0] if team[a] == 1 else [0, 1, 0])
                    tok[j] = np.concatenate([((hist[:-1, a] - p0) / 10).reshape(-1), [p0[0] / 52.5, p0[1] / 34], v / 10, oh])
                    if ok_f[a]:
                        y[j] = fut[:, a] - p0
                        m[j] = True
                    bm[j] = a == n
                S.append(tok)
                Y.append(y)
                M.append(m)
                BALL.append(bm)
    return np.array(S), np.array(Y), np.array(M), np.array(BALL)


# ------------------------------------------------------------------ baselines
def cv_pred(D):
    v = (D[:, -1] - D[:, -3]) / (2 * DT)
    steps = np.arange(1, T + 1)[None, :, None] * DT
    return v[:, None, :] * steps


def fit_damped(D, Y):
    """Per-step multiplier on CV displacement, least squares on train."""
    cv = cv_pred(D)
    num = (cv * Y).sum((0, 2))
    den = (cv * cv).sum((0, 2)) + 1e-9
    return num / den


def kalman_pred(D, q, r):
    """Constant-velocity Kalman filter run over the history, then extrapolated."""
    F = np.array([[1, 0, DT, 0], [0, 1, 0, DT], [0, 0, 1, 0], [0, 0, 0, 1]])
    Hm = np.array([[1, 0, 0, 0], [0, 1, 0, 0]])
    G = np.array([[DT ** 2 / 2, 0], [0, DT ** 2 / 2], [DT, 0], [0, DT]])
    Q = q * G @ G.T
    R = r * np.eye(2)
    n = len(D)
    x = np.zeros((n, 4))
    x[:, :2] = D[:, 0]
    Pc = np.tile(np.diag([r, r, 25.0, 25.0]), (n, 1, 1))
    for k in range(1, H):
        x = x @ F.T
        Pc = F @ Pc @ F.T + Q
        S = Hm @ Pc @ Hm.T + R
        Kg = Pc @ Hm.T @ np.linalg.inv(S)
        innov = D[:, k] - x[:, :2]
        x = x + np.einsum("nij,nj->ni", Kg, innov)
        Pc = (np.eye(4) - Kg @ Hm) @ Pc
    v = x[:, 2:]
    pos = x[:, :2] - D[:, -1]
    steps = np.arange(1, T + 1)[None, :, None] * DT
    return pos[:, None, :] + v[:, None, :] * steps


# ------------------------------------------------------------------ learned models
class MLPK(nn.Module):
    def __init__(self, d_in=FEAT_DIM, hid=256):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(d_in, hid), nn.ReLU(), nn.Linear(hid, hid), nn.ReLU())
        self.traj = nn.Linear(hid, K * T * 2)
        self.logit = nn.Linear(hid, K)

    def forward(self, x):
        h = self.net(x)
        return self.traj(h).view(-1, K, T, 2) * 10.0, self.logit(h)


class GRUK(nn.Module):
    def __init__(self, hid=128):
        super().__init__()
        self.gru = nn.GRU(4, hid, batch_first=True)
        self.ctx = nn.Sequential(nn.Linear(FEAT_DIM, hid), nn.ReLU())
        self.head = nn.Sequential(nn.Linear(2 * hid, 256), nn.ReLU())
        self.traj = nn.Linear(256, K * T * 2)
        self.logit = nn.Linear(256, K)

    def forward(self, x, seq):
        _, h = self.gru(seq)
        z = self.head(torch.cat([h[-1], self.ctx(x)], 1))
        return self.traj(z).view(-1, K, T, 2) * 10.0, self.logit(z)


class TRFK(nn.Module):
    def __init__(self, d_tok=2 * (H - 1) + 7, dm=128):
        super().__init__()
        self.inp = nn.Linear(d_tok, dm)
        layer = nn.TransformerEncoderLayer(dm, 4, 256, dropout=0.0, batch_first=True)
        self.enc = nn.TransformerEncoder(layer, 2)
        self.traj = nn.Linear(dm, K * T * 2)
        self.logit = nn.Linear(dm, K)

    def forward(self, tok, pad):
        h = self.enc(self.inp(tok), src_key_padding_mask=pad)
        b, n, _ = h.shape
        return self.traj(h).view(b, n, K, T, 2) * 10.0, self.logit(h)


def wta_loss(traj, logit, y):
    err = (traj - y[:, None]).norm(dim=-1).mean(-1)  # (B, K) ADE per mode
    best = err.argmin(1)
    reg = err.gather(1, best[:, None]).squeeze(1)
    return reg.mean() + 0.5 * nn.functional.cross_entropy(logit, best), reg.mean()


def seq_from_D(D):
    p0 = D[:, -1:]
    rel = (D - p0) / 10.0
    vel = np.concatenate([np.zeros_like(D[:, :1]), np.diff(D, axis=1)], 1) / DT / 10.0
    return np.concatenate([rel, vel], -1).astype(np.float32)


def train_model(kind, tr, va, epochs=14, bs=1024, lr=2e-3):
    model = {"mlp": MLPK, "gru": GRUK}[kind]().to(DEV)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs)
    Xtr, Ytr, Dtr = (torch.tensor(a, dtype=torch.float32) for a in (tr[0], tr[1], seq_from_D(tr[2])))
    Xva, Yva, Dva = (torch.tensor(a, dtype=torch.float32).to(DEV) for a in (va[0], va[1], seq_from_D(va[2])))
    best, best_state = 1e9, None
    for ep in range(epochs):
        model.train()
        perm = torch.randperm(len(Xtr))
        for i in range(0, len(perm), bs):
            j = perm[i:i + bs]
            x, y, s = Xtr[j].to(DEV), Ytr[j].to(DEV), Dtr[j].to(DEV)
            traj, logit = model(x) if kind == "mlp" else model(x, s)
            loss, _ = wta_loss(traj, logit, y)
            opt.zero_grad()
            loss.backward()
            opt.step()
        sched.step()
        model.eval()
        with torch.no_grad():
            vl = []
            for i in range(0, len(Xva), 8192):
                traj, logit = model(Xva[i:i + 8192]) if kind == "mlp" else model(Xva[i:i + 8192], Dva[i:i + 8192])
                vl.append(wta_loss(traj, logit, Yva[i:i + 8192])[1].item() * len(traj))
            v = sum(vl) / len(Xva)
        print(f"  {kind} epoch {ep + 1}/{epochs} val minADE_K {v:.3f}")
        if v < best:
            best, best_state = v, {k: t.detach().clone() for k, t in model.state_dict().items()}
    model.load_state_dict(best_state)
    return model


def predict(model, kind, X, D):
    model.eval()
    trajs, logits = [], []
    S = seq_from_D(D)
    with torch.no_grad():
        for i in range(0, len(X), 8192):
            x = torch.tensor(X[i:i + 8192]).to(DEV)
            s = torch.tensor(S[i:i + 8192]).to(DEV)
            tr, lg = model(x) if kind == "mlp" else model(x, s)
            trajs.append(tr.cpu().numpy())
            logits.append(lg.cpu().numpy())
    return np.concatenate(trajs), np.concatenate(logits)


def train_trf(tr, va, epochs=14, bs=128, lr=1e-3):
    model = TRFK().to(DEV)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs)
    S, Y, M, _ = (torch.tensor(a) for a in tr)
    Sv, Yv, Mv, _ = (torch.tensor(a).to(DEV) for a in va)
    best, best_state = 1e9, None

    def loss_fn(s, y, m):
        pad = ~(s.abs().sum(-1) > 0)
        traj, logit = model(s, pad)
        sel = m
        return wta_loss(traj[sel], logit[sel], y[sel])

    for ep in range(epochs):
        model.train()
        perm = torch.randperm(len(S))
        for i in range(0, len(perm), bs):
            j = perm[i:i + bs]
            loss, _ = loss_fn(S[j].to(DEV), Y[j].to(DEV), M[j].to(DEV))
            opt.zero_grad()
            loss.backward()
            opt.step()
        sched.step()
        model.eval()
        with torch.no_grad():
            tot, cnt = 0.0, 0
            for i in range(0, len(Sv), 512):
                _, r = loss_fn(Sv[i:i + 512], Yv[i:i + 512], Mv[i:i + 512])
                c = int(Mv[i:i + 512].sum())
                tot += r.item() * c
                cnt += c
        v = tot / cnt
        print(f"  trf epoch {ep + 1}/{epochs} val minADE_K {v:.3f}")
        if v < best:
            best, best_state = v, {k: t.detach().clone() for k, t in model.state_dict().items()}
    model.load_state_dict(best_state)
    return model


# ------------------------------------------------------------------ evaluation
def metrics(pred_top1, Y, isball, pred_k=None):
    out = {}
    for name, m in (("players", ~isball), ("ball", isball)):
        if m.sum() == 0:
            continue
        e = np.linalg.norm(pred_top1[m] - Y[m], axis=-1)  # (n, T)
        row = {"n": int(m.sum())}
        for hs, k in HORIZONS.items():
            row[f"ade{hs}"] = round(float(e[:, :k].mean()), 3)
            row[f"fde{hs}"] = round(float(e[:, k - 1].mean()), 3)
        if pred_k is not None:
            ek = np.linalg.norm(pred_k[m] - Y[m][:, None], axis=-1)  # (n, K, T)
            for hs, k in HORIZONS.items():
                row[f"minade{hs}"] = round(float(ek[:, :, :k].mean(-1).min(1).mean()), 3)
                row[f"minfde{hs}"] = round(float(ek[:, :, k - 1].min(1).mean()), 3)
        out[name] = row
    return out


def top1(traj, logit):
    return traj[np.arange(len(traj)), logit.argmax(1)]


def calib(pred_va, Y_va, b_va, pred_te, Y_te, b_te):
    """Empirical (split-conformal style) radii per horizon step from validation residuals,
    then coverage of those 50 % / 90 % circles on the held-out test match."""
    out = {}
    rad = {}
    for name, mv, mt in (("players", ~b_va, ~b_te), ("ball", b_va, b_te)):
        rv = np.linalg.norm(pred_va[mv] - Y_va[mv], axis=-1)  # (n, T)
        rt = np.linalg.norm(pred_te[mt] - Y_te[mt], axis=-1)
        rad[name] = {}
        cov = {}
        for p in (0.5, 0.9):
            r = np.quantile(rv, p, axis=0)
            rad[name][str(p)] = [round(float(v), 3) for v in r]
            cov[str(p)] = {str(hs): round(float((rt[:, k - 1] <= r[k - 1]).mean()), 3) for hs, k in HORIZONS.items()}
        out[name] = cov
    return out, rad


def main():
    RES.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    print("building datasets ...")
    tr = build([1], 2)
    tr3 = build([3], 2, part=(0, 0.85))
    tr = tuple(np.concatenate([a, b]) for a, b in zip(tr[:4], tr3[:4]))
    va = build([3], 2, part=(0.85, 1.0))[:4]
    te = build([2], 5)[:4]
    print(f"  train {len(tr[0])}  val {len(va[0])}  test {len(te[0])} samples ({time.time() - t0:.0f}s)")
    Xte, Yte, Dte, Bte = te

    results = {"split": {"train": ["metrica-g1", "metrica-g3 (first 85% of each half)"], "val": ["metrica-g3 (last 15% of each half)"], "test": ["metrica-g2 (held out)"],
                         "frozen": "split fixed before any model was trained", "samples": {"train": int(len(tr[0])), "val": int(len(va[0])), "test": int(len(te[0]))}},
               "clock": {"hz": 1 / DT, "history_s": (H - 1) * DT, "horizons_s": list(HORIZONS)}, "device": DEV, "seed": SEED, "models": {}}

    # baselines
    zero = np.zeros_like(Yte)
    results["models"]["CP"] = metrics(zero, Yte, Bte)
    results["models"]["CV"] = metrics(cv_pred(Dte), Yte, Bte)
    damp = fit_damped(tr[2], tr[1])
    results["models"]["DCV"] = metrics(cv_pred(Dte) * damp[None, :, None], Yte, Bte)
    best_kf, best_err = None, 1e9
    sub = np.random.RandomState(0).choice(len(tr[0]), 40000, replace=False)
    for q in (0.5, 2.0, 8.0):
        for r in (0.01, 0.05):
            e = np.linalg.norm(kalman_pred(tr[2][sub], q, r) - tr[1][sub], axis=-1).mean()
            if e < best_err:
                best_err, best_kf = e, (q, r)
    results["models"]["KF"] = metrics(kalman_pred(Dte, *best_kf), Yte, Bte)
    results["models"]["KF"]["params"] = {"q": best_kf[0], "r": best_kf[1]}
    print("baselines done", json.dumps({k: v["players"]["fde3"] for k, v in results["models"].items()}))

    # MLP-K (deployed)
    print("training MLP-K ...")
    mlp = train_model("mlp", tr, va)
    tk, lk = predict(mlp, "mlp", Xte, Dte)
    results["models"]["MLP-K"] = metrics(top1(tk, lk), Yte, Bte, tk)
    tvk, lvk = predict(mlp, "mlp", va[0], va[2])
    cal, sig = calib(top1(tvk, lvk), va[1], va[3], top1(tk, lk), Yte, Bte)
    results["models"]["MLP-K"]["coverage"] = cal

    # latency of the deployed model on CPU, one frame = 23 agents
    mc = MLPK()
    mc.load_state_dict({k: v.cpu() for k, v in mlp.state_dict().items()})
    mc.eval()
    xb = torch.tensor(Xte[:23])
    with torch.no_grad():
        for _ in range(20):
            mc(xb)
        t1 = time.perf_counter()
        for _ in range(200):
            mc(xb)
    results["models"]["MLP-K"]["latency_ms_per_frame_cpu_torch"] = round((time.perf_counter() - t1) / 200 * 1000, 3)

    print("training GRU-K ...")
    gru = train_model("gru", tr, va)
    tg, lg = predict(gru, "gru", Xte, Dte)
    results["models"]["GRU-K"] = metrics(top1(tg, lg), Yte, Bte, tg)

    print("building token sets ...")
    trt = build_tokens([1], 2)
    trt3 = build_tokens([3], 2, part=(0, 0.85))
    trt = tuple(np.concatenate([a, b]) for a, b in zip(trt, trt3))
    vat = build_tokens([3], 2, part=(0.85, 1.0))
    tet = build_tokens([2], 5)
    print("training TRF-K ...")
    trf = train_trf(trt, vat)
    trf.eval()
    S, Y, M, BM = tet
    preds, logs = [], []
    with torch.no_grad():
        for i in range(0, len(S), 256):
            s = torch.tensor(S[i:i + 256]).to(DEV)
            tr_, lg_ = trf(s, ~(s.abs().sum(-1) > 0))
            preds.append(tr_.cpu().numpy())
            logs.append(lg_.cpu().numpy())
    P_ = np.concatenate(preds)[M]
    Lg_ = np.concatenate(logs)[M]
    results["models"]["TRF-K"] = metrics(top1(P_, Lg_), Y[M], BM[M], P_)
    results["models"]["TRF-K"]["note"] = "evaluated on the same test match; sample set differs slightly (frame-level, agents present at t)"

    # export deployed model
    sd = {k: v.cpu().numpy() for k, v in mlp.state_dict().items()}
    order = ["net.0.weight", "net.0.bias", "net.2.weight", "net.2.bias", "traj.weight", "traj.bias", "logit.weight", "logit.bias"]
    blob = np.concatenate([sd[k].astype("<f4").reshape(-1) for k in order])
    (OUT / "forecast_model.bin").write_bytes(blob.tobytes())
    export = {
        "schema": "touchline.forecast/v1", "model": "MLP-K", "K": K, "T": T, "dt": DT, "H": H, "featDim": FEAT_DIM,
        "binary": "forecast_model.bin, float32 little-endian, tensors in `tensors` order, PyTorch (out, in) row-major",
        "tensors": [{"name": k, "shape": list(sd[k].shape)} for k in order], "trajScale": 10.0,
        "radii": sig, "trainedOn": results["split"]["train"],
    }
    (OUT / "forecast_model.json").write_text(json.dumps(export, indent=1))
    # parity fixture for the TypeScript implementation
    fx_idx = np.random.RandomState(1).choice(len(Xte), 5, replace=False)
    fixture = {"hist": [], "x": Xte[fx_idx].tolist(), "traj": tk[fx_idx].tolist(), "logit": lk[fx_idx].tolist()}
    (ROOT / "tests" / "fixtures").mkdir(parents=True, exist_ok=True)
    # feature parity: raw 5 Hz history for one test frame -> python features for every agent
    period, xy, team, attack = load(2)
    P = next(frames_5hz(period, xy))[1]
    t = 600
    hist = P[t - H + 1: t + 1]
    feats = []
    for a in range(len(team) + 1):
        if np.all(np.isfinite(hist[:, a])):
            d = attack["home"]["1"] if a == len(team) else attack["home" if team[a] == 1 else "away"]["1"]
            feats.append({"a": a, "dirn": d, "x": agent_features(hist, team, a == len(team), a, d).tolist()})
    fixture["features"] = {"hist": np.where(np.isfinite(hist), hist, None).tolist(), "team": team.tolist(), "rows": feats}
    (ROOT / "tests" / "fixtures" / "forecast_parity.json").write_text(json.dumps(fixture))
    results["seconds"] = round(time.time() - t0, 1)
    (RES / "forecast.json").write_text(json.dumps(results, indent=1))
    for k, v in results["models"].items():
        p, b = v["players"], v.get("ball", {})
        extra = f" minFDE3 {p['minfde3']}" if "minfde3" in p else ""
        print(f"{k:6s} players ADE3 {p['ade3']:.2f} FDE1 {p['fde1']:.2f} FDE3 {p['fde3']:.2f} FDE5 {p['fde5']:.2f}{extra} | ball FDE1 {b.get('fde1')} FDE3 {b.get('fde3')}")


if __name__ == "__main__":
    main()
