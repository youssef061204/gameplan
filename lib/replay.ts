/* Match Replay engine: StatsBomb events -> timeline, ball/players, live features & style classification. */
import type { Summary } from "./types";

export const SB_EVENTS = (id: number | string) => `https://raw.githubusercontent.com/statsbomb/open-data/master/data/events/${id}.json`;
export const SB_LINEUPS = (id: number | string) => `https://raw.githubusercontent.com/statsbomb/open-data/master/data/lineups/${id}.json`;

/** Replace legal names with common names ("Lionel Andrés Messi Cuccittini" -> "Lionel Messi") throughout raw events. */
export function applyNicknames(raw: any[], lineups: any[]) {
  const nick = new Map<number, string>();
  for (const t of lineups ?? []) for (const p of t.lineup ?? []) if (p.player_nickname) nick.set(p.player_id, p.player_nickname);
  const fix = (o: any) => { if (o && typeof o.id === "number" && nick.has(o.id)) o.name = nick.get(o.id); };
  for (const e of raw) {
    fix(e.player); fix(e.pass?.recipient); fix(e.substitution?.replacement);
    for (const p of e.tactics?.lineup ?? []) fix(p.player);
  }
  return raw;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Ev = {
  i: number;
  t: number; // continuous match clock (s)
  period: number;
  minute: number;
  second: number;
  type: string;
  team: number;
  teamName: string;
  home: boolean;
  player?: { id: number; name: string };
  pos?: string;
  loc?: [number, number]; // team perspective (attacking left -> right)
  g?: [number, number]; // global frame: home attacks right
  gEnd?: [number, number];
  dur: number;
  possession: number;
  pattern: string;
  raw: any;
};

export type MatchMeta = { id: number; date: string; comp: string; home: string; away: string; hid: number; aid: number; hs: number; as: number };

const flip = (p: [number, number]): [number, number] => [120 - p[0], 80 - p[1]];

export function parseEvents(raw: any[], meta: MatchMeta): { events: Ev[]; duration: number; halfEnd: number; lineups: Record<number, { formation: string; players: { id: number; name: string; num: number; pos: string }[] }> } {
  const ts = (e: any) => e.minute * 60 + e.second + (Number(String(e.timestamp).split(".")[1] ?? 0) / 1000);
  const end1 = Math.max(...raw.filter((e) => e.period === 1).map(ts), 2700);
  const end2 = Math.max(...raw.filter((e) => e.period === 2).map(ts), 5400);
  const offset = (p: number) => (p === 1 ? 0 : p === 2 ? end1 - 2700 + 20 : p >= 3 ? end1 - 2700 + 20 + (end2 - 5400) + 20 : 0);
  const lineups: Record<number, { formation: string; players: { id: number; name: string; num: number; pos: string }[] }> = {};
  const events: Ev[] = raw
    .filter((e) => e.period <= 4)
    .map((e) => {
      const home = e.team?.id === meta.hid;
      const loc = e.location as [number, number] | undefined;
      const endRaw = e.pass?.end_location ?? e.carry?.end_location ?? e.shot?.end_location;
      const end = endRaw ? ([endRaw[0], endRaw[1]] as [number, number]) : undefined;
      if (e.type?.name === "Starting XI") {
        lineups[e.team.id] = {
          formation: String(e.tactics?.formation ?? ""),
          players: (e.tactics?.lineup ?? []).map((p: any) => ({ id: p.player.id, name: p.player.name, num: p.jersey_number, pos: p.position.name })),
        };
      }
      return {
        i: e.index,
        t: ts(e) + offset(e.period),
        period: e.period,
        minute: e.minute,
        second: e.second,
        type: e.type?.name ?? "",
        team: e.team?.id,
        teamName: e.team?.name,
        home,
        player: e.player ? { id: e.player.id, name: e.player.name } : undefined,
        pos: e.position?.name,
        loc,
        g: loc ? (home ? loc : flip(loc)) : undefined,
        gEnd: end ? (home ? end : flip(end)) : undefined,
        dur: Number(e.duration ?? 0),
        possession: e.possession,
        pattern: e.play_pattern?.name ?? "",
        raw: e,
      } as Ev;
    })
    .sort((a, b) => a.t - b.t || a.i - b.i);
  const duration = Math.max(...events.map((e) => e.t)) + 5;
  return { events, duration, halfEnd: end1, lineups };
}

/** Ball keyframes (global frame). */
export function ballTrack(events: Ev[]): { t: number; x: number; y: number }[] {
  const k: { t: number; x: number; y: number }[] = [];
  for (const e of events) {
    if (!e.g) continue;
    if (!["Pass", "Carry", "Shot", "Ball Receipt*", "Dribble", "Clearance", "Interception", "Ball Recovery", "Goal Keeper", "Miscontrol", "Duel"].includes(e.type)) continue;
    k.push({ t: e.t, x: e.g[0], y: e.g[1] });
    if (e.gEnd && (e.type === "Pass" || e.type === "Carry")) k.push({ t: e.t + Math.max(e.dur, 0.3), x: e.gEnd[0], y: e.gEnd[1] });
    if (e.type === "Shot" && e.gEnd) k.push({ t: e.t + 0.6, x: e.gEnd[0], y: Math.min(Math.max(e.gEnd[1], 0), 80) });
  }
  k.sort((a, b) => a.t - b.t);
  return k;
}

export function ballAt(track: { t: number; x: number; y: number }[], t: number) {
  if (!track.length) return { x: 60, y: 40 };
  let lo = 0, hi = track.length - 1;
  if (t <= track[0].t) return track[0];
  if (t >= track[hi].t) return track[hi];
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (track[m].t <= t) lo = m; else hi = m;
  }
  const a = track[lo], b = track[hi];
  const f = b.t === a.t ? 1 : Math.min(Math.max((t - a.t) / (b.t - a.t), 0), 1);
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
}

/** Index of last event with time <= t. */
export function eventIndexAt(events: Ev[], t: number) {
  let lo = 0, hi = events.length - 1, ans = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (events[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}

export const isGoal = (e: Ev) => e.type === "Shot" && e.raw.shot?.outcome?.name === "Goal" || (e.type === "Own Goal For");
export const xgOf = (e: Ev) => (e.type === "Shot" ? Number(e.raw.shot?.statsbomb_xg ?? 0) : 0);

const DEF_TYPES = new Set(["Interception", "Ball Recovery", "Clearance", "Block", "Foul Committed"]);
const SET_TYPES = new Set(["Corner", "Free Kick", "Throw-in", "Kick Off", "Goal Kick"]);

/** Mirror of pipeline/extract.py summarize_team() style features for a slice of events. */
export function teamFeatures(evs: Ev[], team: number, minutes: number) {
  const T = evs.filter((e) => e.team === team);
  const O = evs.filter((e) => e.team !== team && e.team != null);
  const open = (arr: Ev[]) => arr.filter((e) => e.type === "Pass" && !SET_TYPES.has(e.raw.pass?.type?.name));
  const tp = open(T), op = open(O);
  const n = Math.max(tp.length, 1);
  const complete = tp.filter((e) => !e.raw.pass.outcome);
  const fwd = complete.map((e) => e.raw.pass.end_location[0] - e.loc![0]);
  const lengths = tp.map((e) => Number(e.raw.pass.length ?? 0));
  const ftT = tp.filter((e) => e.loc![0] >= 80), ftO = op.filter((e) => e.loc![0] >= 80);
  const wide = ftT.filter((e) => e.loc![1] < 18 || e.loc![1] > 62).length;
  const poss = new Map<number, number>();
  tp.forEach((e) => poss.set(e.possession, (poss.get(e.possession) ?? 0) + 1));
  const allT = T.filter((e) => e.type === "Pass");
  const gks = allT.filter((e) => e.raw.pass?.type?.name === "Goal Kick");
  const isTackle = (e: Ev) => e.type === "Duel" && e.raw.duel?.type?.name === "Tackle";
  const def = T.filter((e) => (DEF_TYPES.has(e.type) || isTackle(e)) && e.loc);
  const defHigh = def.filter((e) => e.loc![0] >= 48);
  const oppBuild = op.filter((e) => e.loc![0] <= 72).length;
  const pressures = T.filter((e) => e.type === "Pressure" && e.loc);
  const shots = T.filter((e) => e.type === "Shot");
  const per90 = 90 / Math.max(minutes, 1);
  const xg = shots.reduce((s, e) => s + xgOf(e), 0);
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return {
    possession: tp.length / Math.max(tp.length + op.length, 1),
    pass_accuracy: complete.length / n,
    directness: mean(fwd),
    long_ball_pct: lengths.filter((l) => l >= 35).length / n,
    passes_per_possession: poss.size ? tp.length / poss.size : 0,
    cross_rate: (tp.filter((e) => e.raw.pass.cross).length / n) * 100,
    width: wide / Math.max(ftT.length, 1),
    through_ball_rate: (tp.filter((e) => e.raw.pass.technique?.name === "Through Ball" || e.raw.pass.through_ball).length / n) * 100,
    switch_rate: (tp.filter((e) => e.raw.pass.switch).length / n) * 100,
    ppda: Math.min(oppBuild / Math.max(defHigh.length, 1), 40),
    press_height: mean(pressures.map((e) => e.loc![0])),
    pressing_intensity: pressures.length / Math.max(op.length, 1),
    def_line_height: mean(def.map((e) => e.loc![0])),
    high_turnovers: T.filter((e) => (e.type === "Ball Recovery" || e.type === "Interception") && e.loc && e.loc[0] >= 80).length * per90,
    field_tilt: ftT.length / Math.max(ftT.length + ftO.length, 1),
    dribble_rate: T.filter((e) => e.type === "Dribble").length * per90,
    gk_short: gks.length ? gks.filter((e) => Number(e.raw.pass.length ?? 99) < 35).length / gks.length : 0,
    counter_shot_share: shots.filter((e) => e.pattern === "From Counter").length / Math.max(shots.length, 1),
    shots: shots.length,
    xg,
    passes: tp.length,
  };
}
export type Features = ReturnType<typeof teamFeatures>;

export function classifyStyle(sm: Summary["style_model"], f: Features) {
  const z = sm.features.map((k, i) => {
    let v = (f as unknown as Record<string, number>)[k] ?? 0;
    if (sm.log1p.includes(k)) v = Math.log1p(v);
    return (v - sm.mean[i]) / (sm.scale[i] || 1);
  });
  const d = sm.centroids.map((c) => Math.sqrt(c.reduce((s, cv, i) => s + (cv - z[i]) ** 2, 0)));
  const w = d.map((x) => Math.exp(-x * 1.4));
  const tot = w.reduce((a, b) => a + b, 0);
  const probs = w.map((x) => x / tot);
  const best = probs.indexOf(Math.max(...probs));
  return { style: best, probs, z };
}

const short = (n?: string) => (n ? n.split(" ").slice(-1)[0] : "");

export function describe(e: Ev): { text: string; kind: "goal" | "shot" | "card" | "sub" | "tactic" | "pass" | "def" | "info" } | null {
  const r = e.raw;
  const who = short(e.player?.name);
  switch (e.type) {
    case "Shot": {
      const out = r.shot?.outcome?.name;
      if (out === "Goal") return { text: `GOAL! ${e.player?.name} scores for ${e.teamName} (xG ${xgOf(e).toFixed(2)})`, kind: "goal" };
      const OUT: Record<string, string> = { "Off T": "off target", Saved: "saved", Blocked: "blocked", Wayward: "wide", Post: "hits the post!", "Saved Off Target": "saved", "Saved to Post": "saved onto the post" };
      return { text: `${who} shoots: ${OUT[out] ?? String(out).toLowerCase()} (xG ${xgOf(e).toFixed(2)})`, kind: "shot" };
    }
    case "Own Goal For": return { text: `Own goal! ${e.teamName} benefit`, kind: "goal" };
    case "Pass": {
      const p = r.pass;
      const to = short(p.recipient?.name);
      if (p.goal_assist) return { text: `Assist: ${who} → ${to}`, kind: "pass" };
      if (p.shot_assist) return { text: `Key pass: ${who} finds ${to}`, kind: "pass" };
      if (p.technique?.name === "Through Ball" || p.through_ball) return { text: `${who} threads a through ball${to ? ` to ${to}` : ""}`, kind: "pass" };
      if (p.cross) return { text: `${who} crosses into the box`, kind: "pass" };
      if (p.switch) return { text: `${who} switches play`, kind: "pass" };
      return null;
    }
    case "Dribble": return r.dribble?.outcome?.name === "Complete" ? { text: `${who} beats his man`, kind: "pass" } : null;
    case "Interception": return { text: `${who} intercepts`, kind: "def" };
    case "Foul Committed": {
      const card = r.foul_committed?.card?.name;
      return card ? { text: `${card}: ${e.player?.name} (${e.teamName})`, kind: "card" } : { text: `Foul by ${who}`, kind: "def" };
    }
    case "Bad Behaviour": return r.bad_behaviour?.card ? { text: `${r.bad_behaviour.card.name}: ${e.player?.name}`, kind: "card" } : null;
    case "Substitution": return { text: `Sub ${e.teamName}: ${r.substitution?.replacement?.name} on for ${e.player?.name}`, kind: "sub" };
    case "Tactical Shift": return { text: `${e.teamName} switch shape to ${String(r.tactics?.formation ?? "").split("").join("-")}`, kind: "tactic" };
    case "Half Start": return e.home ? { text: e.period === 1 ? "Kick-off!" : "Second half under way", kind: "info" } : null;
    case "Half End": return e.home ? { text: e.period === 1 ? "Half-time" : "Full-time", kind: "info" } : null;
    default: return null;
  }
}

export function fmtClock(e: { minute: number; second: number } | null) {
  if (!e) return "0:00";
  return `${e.minute}:${String(e.second).padStart(2, "0")}`;
}
