import type { Player, Summary, TeamDetail } from "./types";

export type Bullet = { text: string; detail?: string };

/** Board coordinates for StatsBomb position names, own goal at x=0, attacking toward x=60+. */
export const SLOT_XY: Record<string, [number, number]> = {
  Goalkeeper: [5, 40],
  "Right Back": [19, 69], "Right Center Back": [15, 53], "Center Back": [14, 40], "Left Center Back": [15, 27], "Left Back": [19, 11],
  "Right Wing Back": [27, 71], "Left Wing Back": [27, 9],
  "Right Defensive Midfield": [26, 50], "Center Defensive Midfield": [25, 40], "Left Defensive Midfield": [26, 30],
  "Right Center Midfield": [34, 53], "Center Midfield": [33, 40], "Left Center Midfield": [34, 27],
  "Right Midfield": [41, 69], "Left Midfield": [41, 11],
  "Right Attacking Midfield": [44, 57], "Center Attacking Midfield": [43, 40], "Left Attacking Midfield": [44, 23],
  "Right Wing": [49, 67], "Left Wing": [49, 13],
  "Right Center Forward": [53, 50], "Center Forward": [54, 40], "Left Center Forward": [53, 30], "Secondary Striker": [48, 40],
};

export const ATTR_LABEL: Record<string, string> = {
  SHO: "Shooting", CRE: "Creativity", PAS: "Passing", DRI: "Dribbling", DEF: "Defending", PRS: "Pressing",
  SAV: "Shot-stopping", SWE: "Sweeping",
};

export const shortName = (n: string) => {
  const parts = n.trim().split(/\s+/);
  if (parts.length <= 1) return n;
  const last = parts[parts.length - 1];
  return last.length <= 3 ? parts.slice(-2).join(" ") : last;
};

export function xiPlayers(t: TeamDetail): { slot: string; p: Player }[] {
  if (!t.xi) return [];
  const by = new Map(t.players.map((p) => [p.id, p]));
  return t.xi.slots.flatMap((s) => (by.get(s.id) ? [{ slot: s.pos, p: by.get(s.id)! }] : []));
}

export const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
export const teamOvr = (t: TeamDetail) => Math.round(avg(xiPlayers(t).map((x) => x.p.ovr)));

const STRENGTH_TEXT: Record<string, string> = {
  Possession: "Dominate the ball and dictate the tempo",
  Pressing: "Press relentlessly and win the ball back fast",
  "Press height": "Hunt the ball high up the pitch",
  Directness: "Get forward quickly with vertical passing",
  Width: "Stretch defences with real width",
  Crossing: "Flood the box with crosses",
  "Counter threat": "Deadly on the break",
  Dribbling: "Beat players 1v1",
  "High line": "Squeeze the pitch with a high line",
  "Long balls": "Bypass the press with long balls",
};
const WEAK_TEXT: Record<string, string> = {
  Possession: "Struggle to keep the ball",
  Pressing: "Passive without the ball, so opponents can build freely",
  Dribbling: "Little 1v1 threat, so they're easy to defend in wide areas",
  "Counter threat": "Rarely punish teams on the break",
};

export function teamBullets(s: Summary, t: TeamDetail) {
  const axes = s.radar_axes;
  const strengths: Bullet[] = [];
  const weaknesses: Bullet[] = [];
  const exploit: Bullet[] = [];
  const xi = xiPlayers(t);

  // strengths
  if (t.xg >= 1.55) strengths.push({ text: "Elite chance creation", detail: `${t.xg.toFixed(2)} xG per match` });
  if (t.xga <= 1.05) strengths.push({ text: "Rock-solid defence", detail: `only ${t.xga.toFixed(2)} xG conceded per match` });
  axes
    .map((a, i) => ({ a, v: t.radar[i] }))
    .filter((x) => x.v >= 80)
    .sort((a, b) => b.v - a.v)
    .slice(0, 2)
    .forEach((x) => strengths.push({ text: STRENGTH_TEXT[x.a], detail: `top ${Math.max(1, Math.round(100 - x.v))}% for ${x.a.toLowerCase()}` }));
  const star = [...xi].sort((a, b) => b.p.ovr - a.p.ovr)[0];
  if (star) strengths.push({ text: `Star man: ${star.p.name}`, detail: `${star.p.ovr} rated · ${star.p.goals}G ${star.p.assists}A` });

  // weaknesses
  if (t.xga >= 1.45) weaknesses.push({ text: "Leaky defence", detail: `concede ${t.xga.toFixed(2)} xG per match` });
  if (t.xg <= 1.05) weaknesses.push({ text: "Struggle to create chances", detail: `${t.xg.toFixed(2)} xG per match` });
  axes
    .map((a, i) => ({ a, v: t.radar[i] }))
    .filter((x) => x.v <= 15 && WEAK_TEXT[x.a])
    .slice(0, 1)
    .forEach((x) => weaknesses.push({ text: WEAK_TEXT[x.a], detail: `bottom ${Math.max(1, Math.round(x.v))}% for ${x.a.toLowerCase()}` }));
  const backline = xi.filter((x) => x.p.group === "CB" || x.p.group === "FB");
  const weakLink = [...backline].sort((a, b) => a.p.ovr - b.p.ovr)[0];
  if (weakLink) weaknesses.push({ text: `Weak link: ${weakLink.p.name}`, detail: `${weakLink.slot.toLowerCase()} · ${weakLink.p.ovr} rated` });
  const heel = [...t.weakness].sort((a, b) => b.vs_league - a.vs_league)[0];
  if (heel && heel.vs_league > 0.02) weaknesses.push({ text: `Vulnerable to “${s.patterns[heel.pattern].name}”`, detail: `+${heel.vs_league.toFixed(2)} xG/match vs league` });

  // how to exploit
  const primary = t.primary_style;
  const counter = s.counters[primary]?.ranking[0];
  if (counter) exploit.push({ text: `Play ${s.styles[counter.style].name}`, detail: `best counter to their usual ${s.styles[primary].name} (${counter.adj_pts >= 0 ? "+" : ""}${counter.adj_pts.toFixed(2)} pts/match)` });
  const r = (a: string) => t.radar[axes.indexOf(a)];
  if (r("High line") >= 70) exploit.push({ text: "Run in behind their high line", detail: "early through balls and diagonal runs" });
  else if (r("High line") <= 30) exploit.push({ text: "Be patient against the low block", detail: "use cut-backs and shots from the edge of the box" });
  if (r("Pressing") >= 70) exploit.push({ text: "Play over their press", detail: "go long early or draw them in, then switch" });
  if (weakLink) {
    const side = weakLink.slot.includes("Left") ? "right" : weakLink.slot.includes("Right") ? "left" : "central";
    exploit.push({ text: `Isolate ${shortName(weakLink.p.name)} 1v1`, detail: `overload your ${side} side` });
  }
  if (heel && heel.vs_league > 0.02) exploit.push({ text: "Copy the move that hurts them", detail: s.patterns[heel.pattern].name });

  return { strengths: strengths.slice(0, 4), weaknesses: weaknesses.slice(0, 4), exploit: exploit.slice(0, 4) };
}

export type Duel = { zone: string; att: { team: "us" | "them"; p: Player; slot: string; score: number }; def: { team: "us" | "them"; p: Player; slot: string; score: number } };

const pick = (xi: { slot: string; p: Player }[], prefs: string[]) => {
  for (const pref of prefs) {
    const hit = xi.find((x) => x.slot === pref);
    if (hit) return hit;
  }
  return null;
};
const attScore = (p: Player) => Math.round(avg([p.attrs.SHO ?? 50, p.attrs.DRI ?? 50, p.attrs.CRE ?? 50]));
const defScore = (p: Player) => Math.round(avg([p.attrs.DEF ?? 50, p.attrs.DEF ?? 50, p.attrs.PRS ?? 50]));

const LEFT_ATT = ["Left Wing", "Left Midfield", "Left Attacking Midfield", "Left Center Forward", "Left Wing Back"];
const RIGHT_ATT = ["Right Wing", "Right Midfield", "Right Attacking Midfield", "Right Center Forward", "Right Wing Back"];
const CENTRAL_ATT = ["Center Forward", "Secondary Striker", "Center Attacking Midfield", "Right Center Forward", "Left Center Forward"];
const RIGHT_DEF = ["Right Back", "Right Wing Back", "Right Center Back"];
const LEFT_DEF = ["Left Back", "Left Wing Back", "Left Center Back"];
const CENTRAL_DEF = ["Center Back", "Left Center Back", "Right Center Back"];

export function keyDuels(us: TeamDetail, them: TeamDetail): Duel[] {
  const a = xiPlayers(us), b = xiPlayers(them);
  const out: Duel[] = [];
  const mk = (zone: string, attTeam: "us" | "them", att: ReturnType<typeof pick>, def: ReturnType<typeof pick>) => {
    if (!att || !def) return;
    out.push({
      zone,
      att: { team: attTeam, p: att.p, slot: att.slot, score: attScore(att.p) },
      def: { team: attTeam === "us" ? "them" : "us", p: def.p, slot: def.slot, score: defScore(def.p) },
    });
  };
  mk("Your left flank", "us", pick(a, LEFT_ATT), pick(b, RIGHT_DEF));
  mk("Your right flank", "us", pick(a, RIGHT_ATT), pick(b, LEFT_DEF));
  mk("Through the middle", "us", pick(a, CENTRAL_ATT), pick(b, CENTRAL_DEF));
  mk("Their left flank", "them", pick(b, LEFT_ATT), pick(a, RIGHT_DEF));
  mk("Their right flank", "them", pick(b, RIGHT_ATT), pick(a, LEFT_DEF));
  mk("Their striker", "them", pick(b, CENTRAL_ATT), pick(a, CENTRAL_DEF));
  return out;
}

export function midfieldBattle(us: TeamDetail, them: TeamDetail) {
  const m = (t: TeamDetail) => xiPlayers(t).filter((x) => x.p.group === "MID");
  const score = (t: TeamDetail) => Math.round(avg(m(t).map((x) => avg([x.p.attrs.PAS ?? 50, x.p.attrs.PRS ?? 50, x.p.attrs.DEF ?? 50, x.p.attrs.CRE ?? 50]))));
  return { us: score(us), them: score(them), usN: m(us).length, themN: m(them).length };
}
