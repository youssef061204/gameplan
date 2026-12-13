"""TOUCHLINE data preparation.

Reads the three Metrica Sports sample games (optical tracking, 25 Hz, with synchronised
event annotations) and writes:

  pipeline/touchline_cache/proc/g{n}.npz          full-rate arrays for model training
  public/data/touchline/g{n}/meta.json            match metadata + roster + events (metric coords)
  public/data/touchline/g{n}/c{k}.bin             10 Hz tracking in 60 s chunks (int16 centimetres)
  public/data/touchline/xt.json                   published 12x8 expected-threat grid (Karun Singh)

Coordinate system (schema touchline.gamestate/v1): metres, origin at the centre spot,
x along the pitch length (-52.5..52.5, left goal at -52.5), y across the pitch
(-34..34, +y = the bottom touchline of the provider's camera view). Positions are
exactly as observed: teams swap ends at half time and `attack` in meta.json gives each
team's attacking direction (+1 = towards +x) per period.

Usage:  python pipeline/touchline/prepare.py
"""
from __future__ import annotations

import csv
import json
import re
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "pipeline" / "touchline_cache" / "metrica"
PROC = ROOT / "pipeline" / "touchline_cache" / "proc"
OUT = ROOT / "public" / "data" / "touchline"
BASE = "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data"
L, W = 105.0, 68.0
FPS = 25
OUT_HZ = 10
STEP = FPS // OUT_HZ if FPS % OUT_HZ == 0 else None  # 25/10 is not integral: resample by time
CHUNK_S = 60
NAN16 = -32768


def fetch_raw():
    RAW.mkdir(parents=True, exist_ok=True)
    files = []
    for g in (1, 2):
        for f in ("RawEventsData", "RawTrackingData_Away_Team", "RawTrackingData_Home_Team"):
            files.append((f"Sample_Game_{g}/Sample_Game_{g}_{f}.csv", f"g{g}_{f}.csv"))
    for f in ("Sample_Game_3_events.json", "Sample_Game_3_metadata.xml", "Sample_Game_3_tracking.txt"):
        files.append((f"Sample_Game_3/{f}", f))
    for remote, local in files:
        p = RAW / local
        if not p.exists():
            print("downloading", remote)
            urllib.request.urlretrieve(f"{BASE}/{remote}", p)


def to_m(x, y):
    return (np.asarray(x, float) - 0.5) * L, (np.asarray(y, float) - 0.5) * W


# ---------------------------------------------------------------- games 1 and 2 (CSV)
def read_team_csv(path):
    with open(path, newline="") as fh:
        rows = list(csv.reader(fh))
    jerseys = rows[1]
    header = rows[2]
    cols = []  # (name, jersey, xcol)
    for i, h in enumerate(header):
        if h.startswith("Player"):
            cols.append((h, jerseys[i], i))
    ball_col = header.index("Ball")
    data = np.array([[float(v) if v not in ("", "NaN") else np.nan for v in r] for r in rows[3:]], dtype=np.float64)
    return cols, ball_col, data


def load_csv_game(g):
    hc, hb, hd = read_team_csv(RAW / f"g{g}_RawTrackingData_Home_Team.csv")
    ac, ab, ad = read_team_csv(RAW / f"g{g}_RawTrackingData_Away_Team.csv")
    assert len(hd) == len(ad)
    period = hd[:, 0].astype(int)
    frame = hd[:, 1].astype(int)
    players = []
    xy = []
    for team, cols, d in (("home", hc, hd), ("away", ac, ad)):
        for name, jersey, c in cols:
            players.append({"id": name.replace("Player", "P"), "team": team, "jersey": int(jersey)})
            x, y = to_m(d[:, c], d[:, c + 1])
            xy.append(np.stack([x, y], 1))
    bx, by = to_m(hd[:, hb], hd[:, hb + 1])
    ball = np.stack([bx, by], 1)
    events = []
    with open(RAW / f"g{g}_RawEventsData.csv", newline="") as fh:
        for r in csv.DictReader(fh):
            sx, sy = to_m(float(r["Start X"]) if r["Start X"] != "NaN" else np.nan, float(r["Start Y"]) if r["Start Y"] != "NaN" else np.nan)
            ex, ey = to_m(float(r["End X"]) if r["End X"] != "NaN" else np.nan, float(r["End Y"]) if r["End Y"] != "NaN" else np.nan)
            events.append({
                "team": r["Team"].lower(), "type": r["Type"], "sub": r["Subtype"], "period": int(r["Period"]),
                "f0": int(r["Start Frame"]), "f1": int(r["End Frame"]),
                "from": r["From"].replace("Player", "P") or None, "to": r["To"].replace("Player", "P") or None,
                "sx": float(sx), "sy": float(sy), "ex": float(ex), "ey": float(ey),
            })
    return period, frame, players, np.stack(xy, 1), ball, events


# ---------------------------------------------------------------- game 3 (EPTS FIFA format)
def load_epts_game():
    meta = (RAW / "Sample_Game_3_metadata.xml").read_text(encoding="utf-8")
    plist = re.findall(r'<Player id="(\w+)" teamId="(\w+)">\s*<Name>([^<]*)</Name>\s*<ShirtNumber>(\d+)', meta)
    pinfo = {pid: (team, name, int(num)) for pid, team, name, num in plist}
    chan = dict(re.findall(r'<PlayerChannel channelId="\w+" id="(\w+)" playerId="(\w+)"', meta))
    specs = []
    for m in re.finditer(r'<DataFormatSpecification endFrame="(\d+)" separator=":" startFrame="(\d+)">(.*?)</DataFormatSpecification>', meta, re.S):
        refs = re.findall(r'playerChannelId="(player\d+)_x"', m.group(3))
        specs.append((int(m.group(2)), int(m.group(1)), [chan[f"{r}_x"] for r in refs]))
    order = sorted(pinfo, key=lambda p: (pinfo[p][0], pinfo[p][2]))
    idx = {p: i for i, p in enumerate(order)}
    players = [{"id": f"P{pinfo[p][2]}", "team": "home" if pinfo[p][0] == "FIFATMA" else "away", "jersey": pinfo[p][2]} for p in order]
    lines = (RAW / "Sample_Game_3_tracking.txt").read_text().splitlines()
    n = len(lines)
    xy = np.full((n, len(order), 2), np.nan)
    ball = np.full((n, 2), np.nan)
    frame = np.zeros(n, int)
    period = np.zeros(n, int)
    half2 = int(re.search(r"<Name>second_half_start</Name>\s*<Value>(\d+)", meta).group(1))
    for i, ln in enumerate(lines):
        f, pl, bl = ln.split(":")
        f = int(f)
        frame[i] = f
        period[i] = 1 if f < half2 else 2
        spec = next(s for s in specs if s[0] <= f <= s[1])
        for pid, pv in zip(spec[2], pl.split(";")):
            a, b = pv.split(",")
            if a != "NaN":
                xy[i, idx[pid]] = [float(a), float(b)]
        a, b = bl.split(",")[:2]
        if a != "NaN":
            ball[i] = [float(a), float(b)]
    xy[..., 0], xy[..., 1] = to_m(xy[..., 0], xy[..., 1])
    ball[:, 0], ball[:, 1] = to_m(ball[:, 0], ball[:, 1])
    ev = json.loads((RAW / "Sample_Game_3_events.json").read_text())["data"]
    events = []
    for e in ev:
        st, en = e.get("start") or {}, e.get("end") or {}
        sx, sy = to_m(st.get("x") if st.get("x") is not None else np.nan, st.get("y") if st.get("y") is not None else np.nan)
        ex, ey = to_m(en.get("x") if en.get("x") is not None else np.nan, en.get("y") if en.get("y") is not None else np.nan)
        subs = e.get("subtypes")
        if isinstance(subs, dict):
            subs = [subs]
        events.append({
            "team": "home" if e["team"]["id"] == "FIFATMA" else "away", "type": e["type"]["name"],
            "sub": "-".join(s["name"] for s in subs) if subs else "", "period": e["period"],
            "f0": int(st.get("frame") or 0), "f1": int(en.get("frame") or 0),
            "from": f"P{pinfo[e['from']['id']][2]}" if e.get("from") and e["from"]["id"] in pinfo else None,
            "to": f"P{pinfo[e['to']['id']][2]}" if e.get("to") and e["to"]["id"] in pinfo else None,
            "sx": float(sx), "sy": float(sy), "ex": float(ex), "ey": float(ey),
        })
    return period, frame, players, xy, ball, events


# ---------------------------------------------------------------- shared
def attack_dirs(period, players, xy, gk):
    """Attacking direction per team per period: away from the goal the team's keeper
    guards (sign of the keeper's median x in that period)."""
    out = {}
    ids = [p["id"] for p in players]
    for team in ("home", "away"):
        k = ids.index(gk[team])
        for p in (1, 2):
            mx = np.nanmedian(xy[period == p][:, k, 0])
            out.setdefault(team, {})[str(p)] = 1 if mx < 0 else -1
    return out


def goalkeepers(period, players, xy):
    gk = {}
    for team in ("home", "away"):
        cols = [i for i, pl in enumerate(players) if pl["team"] == team]
        m = period == 1
        sub = xy[m][:, cols, 0]
        # goalkeeper = player with the most extreme mean x towards their own goal
        ok = np.isfinite(sub).sum(0) > 0.5 * len(sub)
        mean = np.where(ok, np.nanmean(np.where(np.isfinite(sub), np.abs(sub), 0), 0), -1)
        gk[team] = players[cols[int(np.argmax(mean))]]["id"]
    return gk


def resample(period, frame, xy, ball):
    """10 Hz by nearest frame on the 25 Hz clock (every 2.5 frames)."""
    t = (frame - frame[0]) / FPS
    tgrid = np.arange(0, t[-1], 1 / OUT_HZ)
    idx = np.searchsorted(t, tgrid)
    idx = np.clip(idx, 0, len(t) - 1)
    return idx, tgrid


def write_game(g, period, frame, players, xy, ball, events):
    PROC.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(PROC / f"g{g}.npz", period=period, frame=frame, xy=xy.astype(np.float32), ball=ball.astype(np.float32))
    (PROC / f"g{g}_players.json").write_text(json.dumps(players))
    (PROC / f"g{g}_events.json").write_text(json.dumps(events))

    idx, tgrid = resample(period, frame, xy, ball)
    od = OUT / f"g{g}"
    od.mkdir(parents=True, exist_ok=True)
    for old in od.glob("c*.bin"):
        old.unlink()
    n = len(players) + 1
    arr = np.concatenate([xy[idx], ball[idx][:, None, :]], 1) * 100.0  # cm
    arr = np.where(np.isnan(arr), NAN16, np.clip(np.round(arr), -32000, 32000)).astype("<i2")
    per = period[idx].astype("<i2")[:, None, None].repeat(2, 2)[:, :1, :1]
    per_bytes = period[idx].astype(np.int8)
    chunk = CHUNK_S * OUT_HZ
    nchunks = int(np.ceil(len(idx) / chunk))
    for k in range(nchunks):
        sl = slice(k * chunk, (k + 1) * chunk)
        blob = per_bytes[sl].tobytes() + arr[sl].tobytes()
        (od / f"c{k}.bin").write_bytes(blob)
    del per
    gk = goalkeepers(period, players, xy)
    att = attack_dirs(period, players, xy, gk)
    # period boundaries in 10 Hz frame index
    half2 = int(np.argmax(period[idx] == 2))
    ev_out = []
    for e in events:
        if e["f0"] <= 0:
            continue
        t0 = (e["f0"] - frame[0]) / FPS
        t1 = (e["f1"] - frame[0]) / FPS if e["f1"] > 0 else t0
        ev_out.append({
            "t": round(t0, 2), "t1": round(t1, 2), "team": e["team"], "type": e["type"], "sub": e["sub"], "from": e["from"], "to": e["to"],
            "sx": None if np.isnan(e["sx"]) else round(e["sx"], 1), "sy": None if np.isnan(e["sy"]) else round(e["sy"], 1),
            "ex": None if np.isnan(e["ex"]) else round(e["ex"], 1), "ey": None if np.isnan(e["ey"]) else round(e["ey"], 1),
        })
    # goals: a SHOT whose subtype contains GOAL
    meta = {
        "schema": "touchline.match/v1",
        "id": f"metrica-g{g}",
        "title": f"Metrica Sports Sample Game {g}",
        "source": "Metrica Sports sample data (github.com/metrica-sports/sample-data). Anonymised optical tracking + event annotations.",
        "hz": OUT_HZ, "chunkSeconds": CHUNK_S, "chunks": nchunks, "frames": int(len(idx)),
        "pitch": {"length": L, "width": W},
        "half2Frame": half2,
        "players": players, "goalkeepers": gk, "attack": att,
        "binary": "per chunk: int8 period[n] then int16 little-endian [n][players+1][2] centimetres, -32768 = not on pitch; last slot = ball",
        "split": "test" if g == 2 else "train",
        "events": ev_out,
    }
    (od / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    print(f"game {g}: {len(frame)} frames @25Hz -> {len(idx)} @10Hz, {len(players)} players, {len(ev_out)} events, {nchunks} chunks")


def main():
    fetch_raw()
    OUT.mkdir(parents=True, exist_ok=True)
    xt_path = OUT / "xt.json"
    if not xt_path.exists():
        grid = json.loads(urllib.request.urlopen("https://karun.in/blog/data/open_xt_12x8_v1.json").read())
        xt_path.write_text(json.dumps({"source": "Karun Singh, 'Introducing Expected Threat (xT)' (2018), open 12x8 grid", "grid": grid}))
    for g in (1, 2):
        write_game(g, *load_csv_game(g))
    write_game(3, *load_epts_game())


if __name__ == "__main__":
    main()
