"""
GamePlan — Stage 1: Extract.

Downloads StatsBomb open event data and reduces each match into a compact
per-team tactical summary (features, pass networks, heatmaps, shot-ending
possession chains). Raw event files are never stored on disk; only the
compact summaries in pipeline/cache/matches/<match_id>.json are kept.

Data: StatsBomb Open Data — https://github.com/statsbomb/open-data
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

BASE = "https://raw.githubusercontent.com/statsbomb/open-data/master/data"
ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
MATCH_DIR = CACHE / "matches"

# Big-5 European leagues, full 2015/16 seasons (complete event coverage).
COMPETITIONS = [
    (2, 27, "Premier League", "2015/16"),
    (11, 27, "La Liga", "2015/16"),
    (9, 27, "Bundesliga", "2015/16"),
    (12, 27, "Serie A", "2015/16"),
    (7, 27, "Ligue 1", "2015/16"),
]

GRID_X, GRID_Y = 12, 8  # heatmap bins over 120 x 80 pitch
DEF_TYPES = {"Interception", "Ball Recovery", "Clearance", "Block", "Foul Committed"}
SET_PIECE_PATTERNS = {"From Corner", "From Free Kick", "From Throw In"}


def fetch_json(url: str, retries: int = 4):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "gameplan-pipeline"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:  # noqa: BLE001 - retry on any network error
            if attempt == retries - 1:
                raise
            time.sleep(1.5 * (attempt + 1))


def grid_bin(loc):
    x = min(max(loc[0], 0), 119.999)
    y = min(max(loc[1], 0), 79.999)
    return int(y / (80 / GRID_Y)) * GRID_X + int(x / (120 / GRID_X))


def is_tackle(ev):
    d = ev.get("duel")
    return ev["type"]["name"] == "Duel" and d and d.get("type", {}).get("name") == "Tackle"


def r1(v):
    return round(float(v), 1)


def summarize_team(events, team_id, opp_id, pos_of):
    """Compute the tactical summary for one team in one match."""
    T = [e for e in events if e.get("team", {}).get("id") == team_id]
    O = [e for e in events if e.get("team", {}).get("id") == opp_id]

    def passes(evs, open_play=True):
        out = []
        for e in evs:
            if e["type"]["name"] != "Pass":
                continue
            p = e["pass"]
            if open_play and p.get("type", {}).get("name") in {"Corner", "Free Kick", "Throw-in", "Kick Off", "Goal Kick"}:
                continue
            out.append(e)
        return out

    tp, op = passes(T), passes(O)
    t_all_p = passes(T, open_play=False)
    n_tp = max(len(tp), 1)
    complete = [e for e in tp if "outcome" not in e["pass"]]
    lengths = [e["pass"].get("length", 0) for e in tp]
    fwd = [e["pass"]["end_location"][0] - e["location"][0] for e in complete]
    long_balls = sum(1 for L in lengths if L >= 35)
    crosses = sum(1 for e in tp if e["pass"].get("cross"))
    throughs = sum(1 for e in tp if e["pass"].get("technique", {}).get("name") == "Through Ball" or e["pass"].get("through_ball"))
    switches = sum(1 for e in tp if e["pass"].get("switch"))
    final_third_t = [e for e in tp if e["location"][0] >= 80]
    final_third_o = [e for e in op if e["location"][0] >= 80]
    wide_ft = sum(1 for e in final_third_t if e["location"][1] < 18 or e["location"][1] > 62)

    # passes per possession
    poss_counts = Counter(e["possession"] for e in tp)
    ppp = sum(poss_counts.values()) / max(len(poss_counts), 1)

    # goal kicks played short
    gks = [e for e in t_all_p if e["pass"].get("type", {}).get("name") == "Goal Kick"]
    gk_short = (sum(1 for e in gks if e["pass"].get("length", 99) < 35) / len(gks)) if gks else 0.0

    # defending: PPDA = opponent passes in their own 60% / our defensive actions in that zone
    def_actions = [e for e in T if (e["type"]["name"] in DEF_TYPES or is_tackle(e)) and e.get("location")]
    def_high = [e for e in def_actions if e["location"][0] >= 48]
    opp_build = sum(1 for e in op if e["location"][0] <= 72)
    ppda = opp_build / max(len(def_high), 1)
    pressures = [e for e in T if e["type"]["name"] == "Pressure" and e.get("location")]
    press_height = sum(e["location"][0] for e in pressures) / max(len(pressures), 1)
    def_height = sum(e["location"][0] for e in def_actions) / max(len(def_actions), 1)
    high_turnovers = sum(
        1 for e in T
        if e["type"]["name"] in {"Ball Recovery", "Interception"} and e.get("location") and e["location"][0] >= 80
    )
    dribbles = sum(1 for e in T if e["type"]["name"] == "Dribble")
    carries = [e for e in T if e["type"]["name"] == "Carry"]
    prog_carries = sum(1 for e in carries if e["carry"]["end_location"][0] - e["location"][0] >= 10)

    shots = [e for e in T if e["type"]["name"] == "Shot"]
    opp_shots = [e for e in O if e["type"]["name"] == "Shot"]
    xg = sum(e["shot"].get("statsbomb_xg", 0) for e in shots)
    xga = sum(e["shot"].get("statsbomb_xg", 0) for e in opp_shots)
    counter_shots = sum(1 for e in shots if e.get("play_pattern", {}).get("name") == "From Counter")
    sp_xg = sum(e["shot"].get("statsbomb_xg", 0) for e in shots if e.get("play_pattern", {}).get("name") in SET_PIECE_PATTERNS)

    features = {
        "possession": len(tp) / max(len(tp) + len(op), 1),
        "pass_accuracy": len(complete) / n_tp,
        "directness": (sum(fwd) / len(fwd)) if fwd else 0.0,
        "long_ball_pct": long_balls / n_tp,
        "passes_per_possession": ppp,
        "cross_rate": crosses / n_tp * 100,
        "width": wide_ft / max(len(final_third_t), 1),
        "through_ball_rate": throughs / n_tp * 100,
        "switch_rate": switches / n_tp * 100,
        "ppda": min(ppda, 40.0),
        "press_height": press_height,
        "pressing_intensity": len(pressures) / max(len(op), 1),
        "def_line_height": def_height,
        "high_turnovers": high_turnovers,
        "field_tilt": len(final_third_t) / max(len(final_third_t) + len(final_third_o), 1),
        "dribble_rate": dribbles,
        "prog_carries": prog_carries,
        "gk_short": gk_short,
        "counter_shot_share": counter_shots / max(len(shots), 1),
        "set_piece_xg_share": sp_xg / xg if xg > 0 else 0.0,
        "shots": len(shots),
        "shots_against": len(opp_shots),
        "xg": xg,
        "xga": xga,
    }
    features = {k: round(v, 4) for k, v in features.items()}

    # heatmaps
    touch = [0] * (GRID_X * GRID_Y)
    defend = [0] * (GRID_X * GRID_Y)
    press = [0] * (GRID_X * GRID_Y)
    for e in T:
        loc = e.get("location")
        if not loc:
            continue
        n = e["type"]["name"]
        if n in {"Pass", "Carry", "Dribble", "Shot", "Ball Receipt*"}:
            touch[grid_bin(loc)] += 1
        if n in DEF_TYPES or is_tackle(e):
            defend[grid_bin(loc)] += 1
        if n == "Pressure":
            press[grid_bin(loc)] += 1

    # pass network keyed by position role
    node_loc = defaultdict(lambda: [0.0, 0.0, 0])
    edges = Counter()
    for e in complete:
        src = e.get("position", {}).get("name")
        rec = e["pass"].get("recipient", {}).get("id")
        dst = pos_of.get(rec)
        if not src:
            continue
        nl = node_loc[src]
        nl[0] += e["location"][0]
        nl[1] += e["location"][1]
        nl[2] += 1
        if dst and dst != src:
            edges[(src, dst)] += 1
    network = {
        "nodes": {k: [r1(v[0] / v[2]), r1(v[1] / v[2]), v[2]] for k, v in node_loc.items() if v[2]},
        "edges": [[a, b, c] for (a, b), c in edges.items() if c >= 2],
    }

    # shots
    shot_list = [
        [r1(e["location"][0]), r1(e["location"][1]), round(e["shot"].get("statsbomb_xg", 0), 3),
         1 if e["shot"].get("outcome", {}).get("name") == "Goal" else 0,
         e.get("play_pattern", {}).get("name", "")]
        for e in shots
    ]

    # shot-ending possession chains (the raw material for "playbooks")
    by_poss = defaultdict(list)
    for e in T:
        by_poss[e["possession"]].append(e)
    chains = []
    for s in shots:
        if s["shot"].get("type", {}).get("name") == "Penalty":
            continue
        seq = [e for e in by_poss[s["possession"]] if e["index"] <= s["index"]]
        pts = []
        for e in seq:
            n = e["type"]["name"]
            if n not in {"Pass", "Carry", "Shot"} or not e.get("location"):
                continue
            pts.append([r1(e["location"][0]), r1(e["location"][1])])
            if n == "Pass" and "outcome" not in e["pass"]:
                pts.append([r1(e["pass"]["end_location"][0]), r1(e["pass"]["end_location"][1])])
        # de-duplicate consecutive near-identical points (pass end == carry start)
        clean = []
        for p in pts:
            if not clean or abs(clean[-1][0] - p[0]) + abs(clean[-1][1] - p[1]) > 1.5:
                clean.append(p)
        if len(clean) >= 2:
            chains.append({
                "p": clean[-14:],
                "xg": round(s["shot"].get("statsbomb_xg", 0), 3),
                "g": 1 if s["shot"].get("outcome", {}).get("name") == "Goal" else 0,
                "pat": s.get("play_pattern", {}).get("name", ""),
            })

    formation = None
    lineup = []
    for e in T:
        if e["type"]["name"] == "Starting XI":
            formation = str(e.get("tactics", {}).get("formation", ""))
            lineup = [{"id": p["player"]["id"], "pos": p["position"]["name"], "num": p.get("jersey_number")}
                      for p in e.get("tactics", {}).get("lineup", [])]
            break

    players = player_stats(events, T, lineup, pos_of)

    return {
        "lineup": lineup,
        "players": players,
        "features": features,
        "formation": formation,
        "heat": {"touch": touch, "defend": defend, "press": press},
        "network": network,
        "shots": shot_list,
        "chains": chains,
    }


def player_stats(events, T, lineup, pos_of):
    """Per-player minutes and per-match counting stats for one team."""
    end_min = max((e.get("minute", 0) for e in events), default=90)
    start = {p["id"]: 0 for p in lineup}
    stop = {}
    for e in T:
        if e["type"]["name"] == "Substitution" and e.get("player"):
            stop[e["player"]["id"]] = e["minute"]
            rep = e.get("substitution", {}).get("replacement", {}).get("id")
            if rep:
                start[rep] = e["minute"]
    st = defaultdict(Counter)
    for e in T:
        pl = e.get("player")
        if not pl:
            continue
        c = st[pl["id"]]
        n = e["type"]["name"]
        if n == "Pass":
            p = e["pass"]
            ptype = p.get("type", {}).get("name")
            if ptype in {"Corner", "Free Kick", "Throw-in", "Kick Off", "Goal Kick"} and ptype != "Corner":
                continue
            c["passes"] += 1
            ok = "outcome" not in p
            if ok:
                c["passes_ok"] += 1
                end = p["end_location"]
                if end[0] - e["location"][0] >= 10 and end[0] >= 60:
                    c["prog_passes"] += 1
                if end[0] >= 102 and 18 <= end[1] <= 62:
                    c["box_passes"] += 1
            if p.get("shot_assist") or p.get("goal_assist"):
                c["key_passes"] += 1
            if p.get("goal_assist"):
                c["assists"] += 1
            if p.get("cross"):
                c["crosses"] += 1
        elif n == "Shot":
            c["shots"] += 1
            c["xg"] += e["shot"].get("statsbomb_xg", 0)
            if e["shot"].get("outcome", {}).get("name") == "Goal":
                c["goals"] += 1
        elif n == "Dribble":
            if e.get("dribble", {}).get("outcome", {}).get("name") == "Complete":
                c["dribbles"] += 1
        elif n == "Carry":
            if e["carry"]["end_location"][0] - e["location"][0] >= 10:
                c["prog_carries"] += 1
        elif n == "Pressure":
            c["pressures"] += 1
        elif n == "Interception":
            c["interceptions"] += 1
        elif n == "Ball Recovery":
            c["recoveries"] += 1
        elif n == "Clearance":
            c["clearances"] += 1
        elif n == "Block":
            c["blocks"] += 1
        elif n == "Duel" and e.get("duel", {}).get("type", {}).get("name") == "Tackle":
            if e["duel"].get("outcome", {}).get("name") in {"Won", "Success In Play", "Success Out"}:
                c["tackles"] += 1
        elif n == "Goal Keeper":
            gk = e.get("goalkeeper", {}).get("type", {}).get("name", "")
            if gk in {"Shot Saved", "Save", "Penalty Saved", "Shot Saved To Post", "Shot Saved Off Target"}:
                c["saves"] += 1
            if gk == "Goal Conceded":
                c["conceded"] += 1
    out = []
    for pid in set(start) | set(st):
        mins = max(stop.get(pid, end_min) - start.get(pid, end_min), 0)
        if mins <= 0 and pid not in start:
            continue
        row = {k: round(v, 3) if isinstance(v, float) else v for k, v in st[pid].items()}
        row["id"] = pid
        row["min"] = mins
        row["pos"] = pos_of.get(pid)
        row["start"] = 1 if start.get(pid) == 0 else 0
        out.append(row)
    return out


def process_match(m, comp_name, season):
    out_path = MATCH_DIR / f"{m['match_id']}.json"
    if out_path.exists():
        return "cached"
    events = fetch_json(f"{BASE}/events/{m['match_id']}.json")
    pos_of = {}
    for e in events:
        if e["type"]["name"] == "Starting XI":
            for p in e.get("tactics", {}).get("lineup", []):
                pos_of[p["player"]["id"]] = p["position"]["name"]
    for e in events:
        if e.get("player") and e.get("position"):
            pos_of.setdefault(e["player"]["id"], e["position"]["name"])

    names = {}
    try:
        for team in fetch_json(f"{BASE}/lineups/{m['match_id']}.json"):
            for p in team["lineup"]:
                names[str(p["player_id"])] = p.get("player_nickname") or p["player_name"]
    except Exception:  # noqa: BLE001 - names are cosmetic
        for e in events:
            if e.get("player"):
                names.setdefault(str(e["player"]["id"]), e["player"]["name"])

    h, a = m["home_team"], m["away_team"]
    hid, aid = h["home_team_id"], a["away_team_id"]
    summary = {
        "names": names,
        "match_id": m["match_id"],
        "competition": comp_name,
        "season": season,
        "date": m["match_date"],
        "week": m.get("match_week"),
        "home": {"id": hid, "name": h["home_team_name"], "score": m["home_score"]},
        "away": {"id": aid, "name": a["away_team_name"], "score": m["away_score"]},
        "teams": {
            str(hid): summarize_team(events, hid, aid, pos_of),
            str(aid): summarize_team(events, aid, hid, pos_of),
        },
    }
    tmp = out_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(summary, separators=(",", ":")), encoding="utf-8")
    os.replace(tmp, out_path)
    return "ok"


def main():
    MATCH_DIR.mkdir(parents=True, exist_ok=True)
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else None
    jobs = []
    for comp_id, season_id, name, season in COMPETITIONS:
        matches = fetch_json(f"{BASE}/matches/{comp_id}/{season_id}.json")
        print(f"{name} {season}: {len(matches)} matches", flush=True)
        for m in matches[:limit] if limit else matches:
            jobs.append((m, name, season))

    done = errors = 0
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=12) as pool:
        futs = {pool.submit(process_match, *j): j[0]["match_id"] for j in jobs}
        for f in as_completed(futs):
            try:
                f.result()
            except Exception as ex:  # noqa: BLE001
                errors += 1
                print(f"  ! match {futs[f]} failed: {ex}", flush=True)
            done += 1
            if done % 50 == 0 or done == len(jobs):
                print(f"  {done}/{len(jobs)} ({time.time() - t0:.0f}s, {errors} errors)", flush=True)
    print("extract complete", flush=True)


if __name__ == "__main__":
    main()
