"""Shared feature construction for TOUCHLINE forecasting.

The browser engine (lib/touchline/forecast.ts) mirrors `agent_features` exactly; a parity
fixture exported by train.py is checked by the TypeScript test-suite.

Conventions
  * model clock: 5 Hz (dt = 0.2 s); history H = 8 samples (1.4 s); horizon T = 25 (5 s)
  * every sample is rotated into the frame of the agent's team so that it attacks +x
    (x, y) -> (d*x, d*y), d = +1/-1. The ball uses the home team's frame.
"""
from __future__ import annotations

import numpy as np

H = 8
T = 25
DT = 0.2
N_MATE = 4
N_OPP = 5
HORIZONS = {1: 5, 2: 10, 3: 15, 5: 25}
FEAT_DIM = 2 * (H - 1) + 2 + 1 + 4 + 4 * N_MATE + 4 * N_OPP + 2  # 59


def _nearest(rel, k):
    """rel: (n, 4) rows [dx, dy, vx, vy] with NaN for missing. Returns k*4 sorted by distance, zero padded."""
    ok = np.isfinite(rel[:, 0])
    r = rel[ok]
    d = np.hypot(r[:, 0], r[:, 1])
    r = r[np.argsort(d)][:k]
    out = np.zeros((k, 4))
    out[: len(r)] = r
    return out.reshape(-1)


def agent_features(hist, team, is_ball_agent, a, dirn):
    """
    hist:   (H, N+1, 2) positions in metres (NaN = absent), last slot = ball. hist[-1] is "now".
    team:   (N,) array of +1 (home) / -1 (away) for player slots
    a:      agent slot index (N == ball)
    dirn:   attacking direction (+1/-1) of the frame the sample is rotated into
    returns (FEAT_DIM,) float32
    """
    P = hist * dirn
    now = P[-1]
    vel = (P[-1] - P[-3]) / (2 * DT)  # 0.4 s finite difference
    p0 = now[a]
    f = []
    f.extend(((P[:-1, a] - p0) / 10.0).reshape(-1))  # 7 x 2 history offsets
    f.extend([p0[0] / 52.5, p0[1] / 34.0])
    f.append(1.0 if is_ball_agent else 0.0)
    ball = now[-1]
    bv = vel[-1]
    if np.isfinite(ball[0]):
        f.extend([(ball[0] - p0[0]) / 10.0, (ball[1] - p0[1]) / 10.0, bv[0] / 10.0, bv[1] / 10.0])
    else:
        f.extend([0.0, 0.0, 0.0, 0.0])
    n = len(team)
    own_team = 1 if is_ball_agent else team[a]
    rel = np.concatenate([(now[:n] - p0) / 10.0, vel[:n] / 10.0], 1)
    mates = rel.copy()
    mates[team != own_team] = np.nan
    if not is_ball_agent:
        mates[a] = np.nan
    opps = rel.copy()
    opps[team == own_team] = np.nan
    f.extend(_nearest(mates, N_MATE))
    f.extend(_nearest(opps, N_OPP))
    # possession proxy: distance from ball to the nearest player of each side
    if np.isfinite(ball[0]):
        d = np.hypot(now[:n, 0] - ball[0], now[:n, 1] - ball[1])
        dm = np.nanmin(np.where(team == own_team, d, np.nan)) if np.any(np.isfinite(np.where(team == own_team, d, np.nan))) else 30
        do = np.nanmin(np.where(team != own_team, d, np.nan)) if np.any(np.isfinite(np.where(team != own_team, d, np.nan))) else 30
        f.extend([min(dm, 30) / 10.0, min(do, 30) / 10.0])
    else:
        f.extend([3.0, 3.0])
    return np.nan_to_num(np.asarray(f, dtype=np.float32))
