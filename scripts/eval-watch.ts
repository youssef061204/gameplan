/**
 * How close a report from simulated watches comes to optical tracking of the same players.
 *
 *   npx tsx scripts/eval-watch.ts tune      choose the smoothing on games 1 and 3
 *   npx tsx scripts/eval-watch.ts           test it on game 2
 *   npx tsx scripts/eval-watch.ts example   write the page's example from game 2
 *
 * A simulated watch takes one position a second. Its error drifts smoothly over about a minute and
 * jitters from fix to fix: 2 m and 0.3 m with good signal, 5 m and 1 m with poor signal. The true numbers
 * come from the 10 Hz tracking itself.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeChunk, type MetricaMeta } from "../lib/touchline/feeds";
import { jitter, prepare, project, running, smooth, teamReport, TUNING, type Fix, type Running, type Window } from "../lib/watch/report";

const ROOT = join(__dirname, "..");
const DATA = join(ROOT, "public/data/touchline");
type Track = { id: string; team: string; points: { t: number; x: number; y: number }[] };

function load(game: number) {
  const meta: MetricaMeta = JSON.parse(readFileSync(join(DATA, `g${game}`, "meta.json"), "utf8"));
  const tracks = new Map<string, Track>();
  let end = 0;
  let second = 0;
  for (let k = 0; k < meta.chunks; k++) {
    const b = readFileSync(join(DATA, `g${game}`, `c${k}.bin`));
    for (const f of decodeChunk(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), meta, k)) {
      end = f.t;
      if (f.period === 2 && !second) second = f.t;
      for (const a of f.agents) {
        if (!tracks.has(a.id)) tracks.set(a.id, { id: a.id, team: a.team, points: [] });
        tracks.get(a.id)!.points.push({ t: f.t, x: a.x, y: a.y });
      }
    }
  }
  const halves: Window[] = [{ start: 0, end: second - 0.1 }, { start: second, end }];
  return { meta, halves, tracks: [...tracks.values()].filter((t) => t.points.length > 6000) };
}

/** Positions averaged over 0.7 s, then speed over 0.2 s. */
function truth(track: Track, halves: Window[]): Running {
  const p = track.points;
  const parts = [];
  let part = [];
  for (let i = 3; i < p.length - 3; i++) {
    if (p[i + 3].t - p[i - 3].t > 0.75) {
      if (part.length > 20) parts.push(part);
      part = [];
      continue;
    }
    let [x, y] = [0, 0];
    for (let k = -3; k <= 3; k++) [x, y] = [x + p[i + k].x / 7, y + p[i + k].y / 7];
    part.push({ t: p[i].t, x, y, v: 0 });
  }
  if (part.length > 20) parts.push(part);
  for (const s of parts)
    s.forEach((q, i) => {
      const [a, b] = [s[Math.max(0, i - 1)], s[Math.min(s.length - 1, i + 1)]];
      q.v = Math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t);
    });
  return running(parts, halves);
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GOOD = [2, 0.3];
const POOR = [5, 1];
const PLACE = { lat: 43.66, lon: -79.39, turn: 0.35 };
/** What a watch on this player would have saved. */
function watch(track: Track, seed: number, [drift, jitter] = GOOD): Fix[] {
  const next = random(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const keep = Math.exp(-1 / 60);
  // Two slow filters in a row, so the error wanders instead of jumping.
  const ease = Math.exp(-1 / 15);
  const size = drift * Math.sqrt(1 + 15 / 60);
  let [fx, fy] = [normal() * size, normal() * size];
  let [ex, ey] = [fx, fy];
  let last = -1;
  const out: Fix[] = [];
  for (const p of track.points) {
    if (Math.floor(p.t) === last) continue;
    last = Math.floor(p.t);
    fx = fx * keep + normal() * size * Math.sqrt(1 - keep * keep);
    fy = fy * keep + normal() * size * Math.sqrt(1 - keep * keep);
    ex = ex * ease + fx * (1 - ease);
    ey = ey * ease + fy * (1 - ease);
    const [x, y] = [p.x + ex + normal() * jitter, p.y + ey + normal() * jitter];
    const [c, s] = [Math.cos(PLACE.turn), Math.sin(PLACE.turn)];
    out.push({
      t: p.t,
      lat: +(PLACE.lat + (x * s + y * c) / 110574).toFixed(6),
      lon: +(PLACE.lon + (x * c - y * s) / (111320 * Math.cos((PLACE.lat * Math.PI) / 180))).toFixed(6),
    });
  }
  return out;
}

const KEYS = ["distance", "highSpeed", "sprints", "topSpeed"] as const;
type Case = { fixes: Fix[]; real: Running; halves: Window[] };
const cases = (games: ReturnType<typeof load>[], noise: number[]): Case[] =>
  games.flatMap((g) => g.tracks.map((t, i) => ({ fixes: watch(t, 100 + i, noise), real: truth(t, g.halves), halves: g.halves })));
function errors(list: Case[], measure: (fixes: Fix[], halves: Window[]) => Running) {
  const rows = list.map((c) => ({ real: c.real, got: measure(c.fixes, c.halves) }));
  return Object.fromEntries(
    KEYS.map((k) => {
      const mean = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
      return [k, { real: mean((r) => r.real[k]), bias: mean((r) => r.got[k] - r.real[k]), error: mean((r) => Math.abs(r.got[k] - r.real[k])) }];
    }),
  ) as Record<(typeof KEYS)[number], { real: number; bias: number; error: number }>;
}
const smoothed = (tuning = TUNING) => (fixes: Fix[], halves: Window[]) => running(smooth(project(fixes, fixes[0]), tuning), halves);
/** Straight lines between fixes, which is what adding up a file's positions does. */
const added = (fixes: Fix[], halves: Window[]) => {
  const p = project(fixes, fixes[0]);
  const steps = p.slice(1).map((q, i) => ({ ...q, v: Math.hypot(q.x - p[i].x, q.y - p[i].y) / (q.t - p[i].t) }));
  return running([steps.map((s, i) => ({ ...s, v: i ? s.v : 0 }))], halves);
};
const show = (name: string, e: ReturnType<typeof errors>) =>
  console.log(name.padEnd(22), KEYS.map((k) => `${k} ${e[k].real.toFixed(1)}: bias ${e[k].bias.toFixed(1)}, error ${e[k].error.toFixed(1)}`).join(" | "));

const mode = process.argv[2];
if (mode === "tune") {
  const games = [load(1), load(3)];
  const [good, poor] = [cases(games, GOOD), cases(games, POOR)];
  show("added up, good", errors(good, added));
  show("added up, poor", errors(poor, added));
  show("as frozen, good", errors(good, smoothed()));
  show("as frozen, poor", errors(poor, smoothed()));
  const all = [];
  console.log("jitter found", [good, poor].map((l) => l.slice(0, 5).map((c) => jitter(project(c.fixes, c.fixes[0])).toFixed(2)).join(" ")).join(" / "));
  for (const acceleration of [2.5, 4])
    for (const scatter of [0.7, 1, 1.4])
      for (const still of [0, 0.15])
        for (const wobble of [0.4, 0.7, 1]) {
          const t = { acceleration, scatter, still, wobble };
          const [e, p] = [errors(good, smoothed(t)), errors(poor, smoothed(t))];
          all.push({ name: Object.values(t).join(" "), e, p, score: KEYS.reduce((s, k) => s + (e[k].error + p[k].error) / e[k].real, 0) });
        }
  all.sort((a, b) => a.score - b.score);
  for (const a of all.slice(0, 5)) {
    show(`${a.name} (${a.score.toFixed(3)})`, a.e);
    show("   poor", a.p);
  }
} else if (mode === "example") {
  const g = load(2);
  const team = g.tracks.filter((t) => t.team === "home");
  const BREAK = 15 * 60; // the tracking leaves half-time out, so the example puts it back
  const start = Date.UTC(2026, 4, 2, 14, 0, 0) / 1000;
  const files = team.map((t, i) => {
    const f = watch(t, 100 + i).map((p) => ({ ...p, t: p.t < g.halves[1].start ? p.t : p.t + BREAK }));
    const coded = (k: "lat" | "lon") => f.map((p, n) => Math.round(p[k] * 1e6) - (n ? Math.round(f[n - 1][k] * 1e6) : 0));
    return { name: `Player ${t.id.slice(1)}`, t: f.map((p, n) => Math.round(p.t) - (n ? Math.round(f[n - 1].t) : 0)), lat: coded("lat"), lon: coded("lon") };
  });
  writeFileSync(join(ROOT, "public/data/watch-example.json"), JSON.stringify({ start, halves: [g.halves[0], { start: g.halves[1].start + BREAK, end: g.halves[1].end + BREAK }], files }));
} else {
  const g = load(2);
  const [good, poor] = [cases([g], GOOD), cases([g], POOR)];
  const out = { players: g.tracks.length, added: errors(good, added), smoothed: errors(good, smoothed()), addedPoor: errors(poor, added), smoothedPoor: errors(poor, smoothed()) };
  show("added up", out.added);
  show("smoothed", out.smoothed);
  show("added up, poor signal", out.addedPoor);
  show("smoothed, poor signal", out.smoothedPoor);
  const gaps: number[] = [];
  for (const side of ["home", "away"]) {
    const team = g.tracks.filter((t) => t.team === side);
    const at = (flip: boolean) => teamReport(prepare(team.map((t, i) => ({ name: t.id, fixes: watch(t, 300 + i) }))), g.halves, flip).players;
    const real = team.map((t) => {
      const sum = { x: 0, y: 0 };
      for (const p of t.points) {
        const sign = (g.meta.attack as Record<string, Record<string, number>>)[side][p.t < g.halves[1].start ? "1" : "2"];
        sum.x += (p.x * sign) / t.points.length;
        sum.y += (p.y * sign) / t.points.length;
      }
      return sum;
    });
    const miss = (flip: boolean) => at(flip).map((p, i) => Math.hypot(p.mean.x - real[i].x, p.mean.y - real[i].y));
    const total = (x: number[]) => x.reduce((a, b) => a + b, 0);
    const [a, b] = [miss(false), miss(true)];
    gaps.push(...(total(a) < total(b) ? a : b));
  }
  const place = { mean: gaps.reduce((a, b) => a + b, 0) / gaps.length, worst: Math.max(...gaps) };
  console.log("average position off by", place);
  writeFileSync(join(ROOT, "pipeline/touchline/results/watch.json"), JSON.stringify({ ...out, place }, null, 1));
}
