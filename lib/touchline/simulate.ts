/**
 * Counterfactual pass simulator. Starting from an observed state, it plays an alternative pass
 * many times with sampled physical parameters and reports the outcome distribution.
 *
 * Physics: players accelerate at <= 7 m/s^2 up to a sampled top speed (N(7, 0.6) m/s, capped
 * at 9.5), after a sampled reaction time (N(0.7, 0.12) s); the ball travels in a straight line
 * at a sampled speed with exponential drag. A defender intercepts when they can reach a point
 * on the ball's path before the ball, with a logistic control probability on the time margin.
 * Offside is checked at the moment of the pass. Outcomes are model estimates, not facts.
 */
import type { Agent, GameFrame, MatchInfo } from "./schema";
import { xtAt, type XT } from "./models";

export type SimOutcome = "complete" | "intercepted" | "loose-won" | "loose-lost" | "offside";
export type SimResult = {
  n: number;
  counts: Record<SimOutcome, number>;
  completion: number; ci90: [number, number];
  meanValue: number;
  interceptors: { id: string; share: number }[];
  samples: { tx: number; ty: number; outcome: SimOutcome; ix?: number; iy?: number; flight: number }[];
  defenders: { id: string; x: number; y: number }[]; // median defensive reaction at ball arrival
  seed: number;
};

/** Small deterministic PRNG so a given scenario reproduces exactly. */
export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(r: () => number) {
  const u = Math.max(1e-9, r()), v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const ACC = 7;
/** Time for a player starting with velocity v to reach a point, with accel/top-speed limits. */
export function reachTime(a: { x: number; y: number; vx: number; vy: number }, px: number, py: number, react: number, vmax: number) {
  // during the reaction time the player keeps drifting with current velocity
  const sx = a.x + a.vx * react, sy = a.y + a.vy * react;
  const dx = px - sx, dy = py - sy; const d = Math.sqrt(dx * dx + dy * dy);
  const tAcc = vmax / ACC, dAcc = 0.5 * ACC * tAcc * tAcc;
  const run = d <= dAcc ? Math.sqrt((2 * d) / ACC) : tAcc + (d - dAcc) / vmax;
  return react + run;
}

/** Ball distance after time t with initial speed v0 and drag coefficient k: (v0/k)(1-e^{-kt}). */
function ballTimeTo(dist: number, v0: number, k = 0.25) {
  const max = v0 / k;
  if (dist >= max * 0.999) return Infinity;
  return -Math.log(1 - (dist * k) / v0) / k;
}

export function simulatePass(f: GameFrame, info: MatchInfo, xt: XT, passerId: string, targetId: string, dir: number, n = 300, seed = 1234, agents: Agent[] = f.agents): SimResult {
  const rnd = mulberry32(seed);
  const passer = agents.find((a) => a.id === passerId)!;
  const target = agents.find((a) => a.id === targetId)!;
  const team = passer.team;
  const opps = agents.filter((a) => a.team !== team && (a.team === "home" || a.team === "away"));
  const mates = agents.filter((a) => a.team === team && a.id !== passerId);
  const counts: Record<SimOutcome, number> = { complete: 0, intercepted: 0, "loose-won": 0, "loose-lost": 0, offside: 0 };
  const icpt = new Map<string, number>();
  const samples: SimResult["samples"] = [];
  let value = 0;
  const L = info.pitch.length, W = info.pitch.width;
  // offside at the moment of the pass (attacking frame)
  const oppDepth = opps.map((o) => o.x * dir).sort((a, b) => b - a);
  const tx0 = target.x * dir;
  const offside = tx0 > 0 && tx0 > (oppDepth[1] ?? 99) && tx0 > passer.x * dir;
  const ballFrom = f.ball && Math.hypot(f.ball.x - passer.x, f.ball.y - passer.y) < 3 ? f.ball : { x: passer.x, y: passer.y };
  const flights: number[] = [];

  for (let s = 0; s < n; s++) {
    if (offside) { counts.offside++; samples.push({ tx: target.x, ty: target.y, outcome: "offside", flight: 0 }); value -= xtAt(xt, -tx0, -target.y * dir, L, W); continue; }
    const v0 = Math.min(26, Math.max(10, 17 + 3 * gauss(rnd)));
    // lead the receiver: aim where they will be after the nominal flight, with execution noise
    const d0 = Math.hypot(target.x - ballFrom.x, target.y - ballFrom.y);
    const tNom = ballTimeTo(d0, v0) || d0 / v0;
    const lead = Math.min(1.2, Number.isFinite(tNom) ? tNom : 1.2);
    const noise = 0.6 + 0.045 * d0;
    let tx = target.x + target.vx * lead + noise * gauss(rnd);
    let ty = target.y + target.vy * lead + noise * gauss(rnd);
    tx = Math.max(-L / 2, Math.min(L / 2, tx)); ty = Math.max(-W / 2, Math.min(W / 2, ty));
    const dist = Math.hypot(tx - ballFrom.x, ty - ballFrom.y);
    const flight = ballTimeTo(dist, v0);
    if (!Number.isFinite(flight)) { counts["loose-lost"]++; samples.push({ tx, ty, outcome: "loose-lost", flight: 0 }); value -= xtAt(xt, -tx * dir, -ty * dir, L, W); continue; }
    flights.push(flight);
    // interception along the path: earliest defender to beat the ball to a path point
    let caught: { id: string; x: number; y: number; t: number } | null = null;
    const params = opps.map(() => ({ react: Math.max(0.3, 0.7 + 0.12 * gauss(rnd)), vmax: Math.min(9.5, Math.max(5, 7 + 0.6 * gauss(rnd))) }));
    for (let k = 1; k <= 16 && !caught; k++) {
      const fr = k / 16;
      const px = ballFrom.x + fr * (tx - ballFrom.x), py = ballFrom.y + fr * (ty - ballFrom.y);
      const tb = ballTimeTo(fr * dist, v0);
      for (let q = 0; q < opps.length && !caught; q++) {
        const o = opps[q];
        const to = reachTime(o, px, py, params[q].react, params[q].vmax);
        const margin = tb - to; // positive = defender there first
        const pControl = 1 / (1 + Math.exp(-margin / 0.12));
        if (rnd() < pControl * 0.9) caught = { id: o.id, x: px, y: py, t: tb };
      }
    }
    let outcome: SimOutcome;
    if (caught) {
      const c = caught as { id: string; x: number; y: number };
      outcome = "intercepted";
      icpt.set(c.id, (icpt.get(c.id) ?? 0) + 1);
      samples.push({ tx, ty, outcome, ix: c.x, iy: c.y, flight });
      value -= xtAt(xt, -c.x * dir, -c.y * dir, L, W);
    } else {
      // reception: does the intended receiver (or any teammate) beat the nearest opponent to the ball?
      const tr = reachTime(target, tx, ty, 0.2, 7.5);
      let bestMate = tr;
      for (const m of mates) if (m.id !== targetId) bestMate = Math.min(bestMate, reachTime(m, tx, ty, 0.5, 7.2));
      let bestOpp = Infinity;
      opps.forEach((o, q) => { bestOpp = Math.min(bestOpp, reachTime(o, tx, ty, params[q].react, params[q].vmax)); });
      if (tr <= flight + 0.35 && tr < bestOpp) outcome = "complete";
      else outcome = bestMate < bestOpp ? "loose-won" : "loose-lost";
      samples.push({ tx, ty, outcome, flight });
      if (outcome === "loose-lost") value -= xtAt(xt, -tx * dir, -ty * dir, L, W);
      else value += xtAt(xt, tx * dir, ty * dir, L, W) - xtAt(xt, passer.x * dir, passer.y * dir, L, W);
    }
    counts[outcome]++;
  }
  const good = counts.complete + counts["loose-won"];
  const p = good / n;
  // Wilson interval for the completion rate (Monte-Carlo uncertainty only)
  const z = 1.645, den = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / den, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  // median defensive reaction: each defender runs towards the median ball destination for the median flight
  flights.sort((a, b) => a - b);
  const mf = flights[Math.floor(flights.length / 2)] ?? 0;
  const mx = median(samples.map((q) => q.tx)), my = median(samples.map((q) => q.ty));
  const defenders = opps.map((o) => {
    const dx = mx - o.x, dy = my - o.y, d = Math.hypot(dx, dy) || 1;
    const run = Math.max(0, mf - 0.7) * 6.5;
    // keep a team-shape constraint: nobody closes more than half the gap to the ball destination
    const step = Math.min(run, d * 0.5);
    return { id: o.id, x: o.x + (dx / d) * step, y: o.y + (dy / d) * step };
  });
  return {
    n, counts, completion: p, ci90: [Math.max(0, c - h), Math.min(1, c + h)], meanValue: value / n,
    interceptors: [...icpt.entries()].map(([id, k]) => ({ id, share: k / n })).sort((a, b) => b.share - a.share).slice(0, 3),
    samples, defenders, seed,
  };
}

const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/** Apply a "what if" edit to the state: move one player, or shift a whole unit up/down the pitch. */
export function editState(agents: Agent[], edit: { move?: { id: string; x: number; y: number }; shift?: { team: "home" | "away"; dx: number; dir: number } }): Agent[] {
  return agents.map((a) => {
    if (edit.move && a.id === edit.move.id) return { ...a, x: edit.move.x, y: edit.move.y, vx: 0, vy: 0 };
    if (edit.shift && a.team === edit.shift.team) return { ...a, x: a.x + edit.shift.dx * edit.shift.dir };
    return a;
  });
}
