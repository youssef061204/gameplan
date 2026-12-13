/**
 * Analytical models used live in the browser.
 *  - pitchControl: Spearman (2018) physics-based potential pitch control, following the
 *    open Friends-of-Tracking implementation by Laurie Shaw (same default parameters).
 *  - Forecaster: the MLP-K network trained in pipeline/touchline/train_forecast.py, with a
 *    feature function that mirrors pipeline/touchline/features.py (checked by tests).
 *  - PassModel: logistic regression trained in pipeline/touchline/train_pass.py.
 *  - xT: Karun Singh's open 12x8 expected-threat grid.
 */
import type { Agent, GameFrame, MatchInfo } from "./schema";

// ------------------------------------------------------------------ pitch control
export const PC = { accel: 7, vmax: 5, reaction: 0.7, sigma: 0.45, lambda: 4.3, ballSpeed: 15, dt: 0.04, maxT: 10, tol: 0.01 };

export type PCGrid = { nx: number; ny: number; home: Float32Array; attacking: "home" | "away"; ms: number };

/** Probability that the home team controls each cell if the ball were played there now. */
export function pitchControl(f: GameFrame, info: MatchInfo, nx = 32, ny = 21, override?: Agent[]): PCGrid {
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const agents = override ?? f.agents;
  const L = info.pitch.length, W = info.pitch.width;
  const attacking: "home" | "away" = f.possession.team ?? "home";
  const att = agents.filter((a) => a.team === attacking);
  const def = agents.filter((a) => a.team === (attacking === "home" ? "away" : "home"));
  const ball = f.ball ?? { x: 0, y: 0 };
  const out = new Float32Array(nx * ny);
  const k = Math.PI / Math.sqrt(3) / PC.sigma;
  const ttc = 3 * Math.log(10) * (Math.sqrt(3) * PC.sigma / Math.PI + 1 / PC.lambda);
  const tti = (a: Agent, x: number, y: number) => {
    const rx = a.x + a.vx * PC.reaction, ry = a.y + a.vy * PC.reaction;
    return PC.reaction + Math.hypot(x - rx, y - ry) / PC.vmax;
  };
  const ta = new Float64Array(att.length), td = new Float64Array(def.length);
  const pa = new Float64Array(att.length), pd = new Float64Array(def.length);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = -L / 2 + (i + 0.5) * (L / nx), y = -W / 2 + (j + 0.5) * (W / ny);
    const tBall = Math.hypot(x - ball.x, y - ball.y) / PC.ballSpeed;
    let minA = 1e9, minD = 1e9;
    for (let q = 0; q < att.length; q++) { ta[q] = tti(att[q], x, y); if (ta[q] < minA) minA = ta[q]; }
    for (let q = 0; q < def.length; q++) { td[q] = tti(def[q], x, y); if (td[q] < minD) minD = td[q]; }
    let pAtt: number;
    if (minA - Math.max(tBall, minD) >= ttc) pAtt = 0;
    else if (minD - Math.max(tBall, minA) >= ttc) pAtt = 1;
    else {
      pa.fill(0); pd.fill(0);
      let tot = 0, sa = 0, sd = 0;
      for (let t = tBall - PC.dt; t < tBall + PC.maxT && 1 - tot > PC.tol; t += PC.dt) {
        sa = 0; sd = 0;
        for (let q = 0; q < att.length; q++) {
          if (ta[q] - minA >= ttc) continue;
          const d = (1 - tot) / (1 + Math.exp(-k * (t - ta[q]))) * PC.lambda * PC.dt;
          pa[q] += Math.max(0, d);
        }
        for (let q = 0; q < def.length; q++) {
          if (td[q] - minD >= ttc) continue;
          const d = (1 - tot) / (1 + Math.exp(-k * (t - td[q]))) * PC.lambda * PC.dt;
          pd[q] += Math.max(0, d);
        }
        for (let q = 0; q < att.length; q++) sa += pa[q];
        for (let q = 0; q < def.length; q++) sd += pd[q];
        tot = sa + sd;
      }
      pAtt = sa + sd > 0 ? sa / (sa + sd) : 0.5;
    }
    out[j * nx + i] = attacking === "home" ? pAtt : 1 - pAtt;
  }
  return { nx, ny, home: out, attacking, ms: (typeof performance !== "undefined" ? performance.now() : 0) - t0 };
}

/** Each player's dominant region: cells they would reach first (time-to-intercept), in m². */
export function dominantRegions(agents: Agent[], info: MatchInfo, nx = 42, ny = 27) {
  const L = info.pitch.length, W = info.pitch.width;
  const area = (L / nx) * (W / ny);
  const out = new Map<string, number>();
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = -L / 2 + (i + 0.5) * (L / nx), y = -W / 2 + (j + 0.5) * (W / ny);
    let best: Agent | null = null, bt = 1e9;
    for (const a of agents) {
      if (a.team !== "home" && a.team !== "away") continue;
      const t = PC.reaction + Math.hypot(x - (a.x + a.vx * PC.reaction), y - (a.y + a.vy * PC.reaction)) / PC.vmax;
      if (t < bt) { bt = t; best = a; }
    }
    if (best) out.set(best.id, (out.get(best.id) ?? 0) + area);
  }
  return out;
}

// ------------------------------------------------------------------ xT
export type XT = { grid: number[][] };
/** Threat of a location for a team attacking towards +x in its own frame (x already rotated). */
export function xtAt(xt: XT, x: number, y: number, L = 105, W = 68) {
  const c = Math.min(11, Math.max(0, Math.floor(((x + L / 2) / L) * 12)));
  const r = Math.min(7, Math.max(0, Math.floor(((y + W / 2) / W) * 8)));
  return xt.grid[r][c];
}

// ------------------------------------------------------------------ pass model
export type PassModelJSON = { features: string[]; mu: number[]; sd: number[]; w: number[]; b: number; physics: { reaction: number; vmax: number; vball: number } };

/** Feature vector, mirroring pipeline/touchline/train_pass.py `features` (attacking frame, +x). */
export function passFeatures(m: PassModelJSON, p: [number, number], q: [number, number], opp: [number, number][]) {
  const { reaction, vmax, vball } = m.physics;
  const sx = q[0] - p[0], sy = q[1] - p[1];
  const L2 = sx * sx + sy * sy + 1e-12;
  let laneMin = 30, laneN = 0;
  for (const o of opp) {
    const t = Math.max(0, Math.min(1, ((o[0] - p[0]) * sx + (o[1] - p[1]) * sy) / L2));
    const d = Math.hypot(o[0] - (p[0] + t * sx), o[1] - (p[1] + t * sy));
    if (d < laneMin) laneMin = d;
    if (d < 2.5) laneN++;
  }
  let margin = opp.length ? 1e9 : 3;
  for (let k = 0; k < 10 && opp.length; k++) {
    const f = 0.1 + (0.9 * k) / 9;
    const px = p[0] + f * sx, py = p[1] + f * sy;
    const tb = Math.hypot(px - p[0], py - p[1]) / vball;
    let mo = 1e9;
    for (const o of opp) mo = Math.min(mo, Math.hypot(o[0] - px, o[1] - py));
    margin = Math.min(margin, reaction + mo / vmax - tb);
  }
  const press = opp.length ? Math.min(...opp.map((o) => Math.hypot(o[0] - p[0], o[1] - p[1]))) : 30;
  const tgtOpp = opp.length ? Math.min(...opp.map((o) => Math.hypot(o[0] - q[0], o[1] - q[1]))) : 30;
  return [Math.hypot(sx, sy), sx, q[0], Math.abs(q[1]), Math.min(press, 30), Math.min(tgtOpp, 30), Math.min(laneMin, 30), laneN, Math.max(-3, Math.min(5, margin))];
}

export function passProb(m: PassModelJSON, feats: number[]) {
  let z = m.b;
  for (let i = 0; i < feats.length; i++) z += m.w[i] * (feats[i] - m.mu[i]) / m.sd[i];
  return 1 / (1 + Math.exp(-z));
}

export type PassOption = { to: string; x: number; y: number; p: number; xtGain: number; value: number; laneMin: number; dist: number; offside: boolean };

/** Every teammate of the ball carrier as a passing option, scored by the trained model and xT. */
export function passOptions(f: GameFrame, info: MatchInfo, m: PassModelJSON, xt: XT, dir: number, agents = f.agents): PassOption[] {
  const holderId = f.possession.playerId;
  const holder = agents.find((a) => a.id === holderId);
  if (!holder || (holder.team !== "home" && holder.team !== "away")) return [];
  const R = (a: { x: number; y: number }): [number, number] => [a.x * dir, a.y * dir];
  const p = R(holder);
  const opp = agents.filter((a) => a.team !== holder.team && (a.team === "home" || a.team === "away")).map(R);
  const oppDepth = opp.map((o) => o[0]).sort((a, b) => b - a);
  const secondLast = oppDepth[1] ?? 99;
  const L = info.pitch.length, W = info.pitch.width;
  const here = xtAt(xt, p[0], p[1], L, W);
  return agents.filter((a) => a.team === holder.team && a.id !== holder.id).map((a) => {
    const q = R(a);
    const feats = passFeatures(m, p, q, opp);
    const prob = passProb(m, feats);
    const gain = xtAt(xt, q[0], q[1], L, W) - here;
    const mid: [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const lossCost = xtAt(xt, -mid[0], -mid[1], L, W); // threat handed to the opponent where it is most likely lost
    const offside = q[0] > 0 && q[0] > secondLast && q[0] > p[0];
    return { to: a.id, x: a.x, y: a.y, p: offside ? 0 : prob, xtGain: gain, value: offside ? -lossCost : prob * gain - (1 - prob) * lossCost, laneMin: feats[6], dist: feats[0], offside };
  }).sort((a, b) => b.value - a.value);
}

// ------------------------------------------------------------------ forecaster
export type ForecastMeta = { K: number; T: number; dt: number; H: number; featDim: number; tensors: { name: string; shape: number[] }[]; trajScale: number; radii: { players: Record<string, number[]>; ball: Record<string, number[]> } };

export type Forecast = { id: string; isBall: boolean; modes: { p: number; path: [number, number][] }[]; r50: number[]; r90: number[] };

const N_MATE = 4, N_OPP = 5;

function nearestBlock(rows: number[][], k: number) {
  const ok = rows.filter((r) => Number.isFinite(r[0])).map((r) => ({ r, d: Math.hypot(r[0], r[1]) }));
  ok.sort((a, b) => a.d - b.d);
  const out = new Array(k * 4).fill(0);
  ok.slice(0, k).forEach((o, i) => { for (let j = 0; j < 4; j++) out[i * 4 + j] = o.r[j]; });
  return out;
}

/**
 * Mirror of features.py agent_features.
 * hist: H x (N+1) x 2 (NaN = missing), last slot = ball; team: N entries of +1/-1.
 */
export function agentFeatures(hist: number[][][], team: number[], isBall: boolean, a: number, dirn: number, H = 8, DT = 0.2): Float32Array {
  const P = hist.map((row) => row.map((p) => [p[0] * dirn, p[1] * dirn]));
  const now = P[H - 1];
  const vel = now.map((p, s) => [(p[0] - P[H - 3][s][0]) / (2 * DT), (p[1] - P[H - 3][s][1]) / (2 * DT)]);
  const p0 = now[a];
  const f: number[] = [];
  for (let k = 0; k < H - 1; k++) f.push((P[k][a][0] - p0[0]) / 10, (P[k][a][1] - p0[1]) / 10);
  f.push(p0[0] / 52.5, p0[1] / 34);
  f.push(isBall ? 1 : 0);
  const n = team.length;
  const ball = now[n], bv = vel[n];
  if (Number.isFinite(ball[0])) f.push((ball[0] - p0[0]) / 10, (ball[1] - p0[1]) / 10, bv[0] / 10, bv[1] / 10);
  else f.push(0, 0, 0, 0);
  const own = isBall ? 1 : team[a];
  const rel = (s: number) => [(now[s][0] - p0[0]) / 10, (now[s][1] - p0[1]) / 10, vel[s][0] / 10, vel[s][1] / 10];
  const mates: number[][] = [], opps: number[][] = [];
  for (let s = 0; s < n; s++) {
    const r = rel(s);
    if (team[s] === own) { if (isBall || s !== a) mates.push(r); }
    else opps.push(r);
  }
  f.push(...nearestBlock(mates, N_MATE), ...nearestBlock(opps, N_OPP));
  if (Number.isFinite(ball[0])) {
    let dm = Infinity, dO = Infinity;
    for (let s = 0; s < n; s++) {
      const d = Math.hypot(now[s][0] - ball[0], now[s][1] - ball[1]);
      if (!Number.isFinite(d)) continue;
      if (team[s] === own) dm = Math.min(dm, d); else dO = Math.min(dO, d);
    }
    f.push(Math.min(Number.isFinite(dm) ? dm : 30, 30) / 10, Math.min(Number.isFinite(dO) ? dO : 30, 30) / 10);
  } else f.push(3, 3);
  return Float32Array.from(f.map((v) => (Number.isFinite(v) ? v : 0)));
}

export class Forecaster {
  meta: ForecastMeta;
  private W: Record<string, Float32Array> = {};
  constructor(meta: ForecastMeta, buf: ArrayBuffer) {
    this.meta = meta;
    let off = 0;
    const all = new Float32Array(buf);
    for (const t of meta.tensors) {
      const n = t.shape.reduce((a, b) => a * b, 1);
      this.W[t.name] = all.subarray(off, off + n);
      off += n;
    }
  }

  static async load(base = "/data/touchline") {
    const [m, b] = await Promise.all([fetch(`${base}/forecast_model.json`).then((r) => r.json()), fetch(`${base}/forecast_model.bin`).then((r) => r.arrayBuffer())]);
    return new Forecaster(m, b);
  }

  private dense(x: Float32Array, w: string, b: string, relu: boolean) {
    const W = this.W[w], B = this.W[b];
    const nOut = B.length, nIn = x.length;
    const y = new Float32Array(nOut);
    for (let o = 0; o < nOut; o++) {
      let s = B[o];
      const row = o * nIn;
      for (let i = 0; i < nIn; i++) s += W[row + i] * x[i];
      y[o] = relu && s < 0 ? 0 : s;
    }
    return y;
  }

  /** Raw network output for one feature vector: K x T x 2 displacements and K logits. */
  run(x: Float32Array) {
    const h1 = this.dense(x, "net.0.weight", "net.0.bias", true);
    const h2 = this.dense(h1, "net.2.weight", "net.2.bias", true);
    const traj = this.dense(h2, "traj.weight", "traj.bias", false).map((v) => v * this.meta.trajScale);
    const logit = this.dense(h2, "logit.weight", "logit.bias", false);
    return { traj, logit };
  }

  /**
   * Forecast every agent from 5 Hz history sampled out of the engine (causal: times <= now).
   * `samples[k]` maps agent id -> position at now - (H-1-k)*dt; ball under key "__ball".
   */
  predict(samples: Map<string, [number, number]>[], teams: Map<string, "home" | "away">, dirOf: (team: "home" | "away") => number, ids?: string[]): Forecast[] {
    const { H, K, T } = this.meta;
    const players = [...teams.keys()];
    const team = players.map((id) => (teams.get(id) === "home" ? 1 : -1));
    const hist = samples.map((m) => [...players.map((id) => m.get(id) ?? [NaN, NaN]), m.get("__ball") ?? [NaN, NaN]]);
    if (hist.length !== H) return [];
    const out: Forecast[] = [];
    const want = ids ? new Set(ids) : null;
    for (let a = 0; a <= players.length; a++) {
      const isBall = a === players.length;
      const id = isBall ? "__ball" : players[a];
      if (want && !want.has(id)) continue;
      if (!hist.every((row) => Number.isFinite(row[a][0]))) continue;
      const d = isBall ? dirOf("home") : dirOf(teams.get(id)!);
      const x = agentFeatures(hist, team, isBall, a, d, H, this.meta.dt);
      const { traj, logit } = this.run(x);
      const mx = Math.max(...logit);
      const ex = Array.from(logit, (v) => Math.exp(v - mx));
      const z = ex.reduce((s, v) => s + v, 0);
      const p0 = hist[H - 1][a];
      const modes = ex.map((e, k) => ({
        p: e / z,
        path: Array.from({ length: T }, (_, s) => [p0[0] + traj[(k * T + s) * 2] * d, p0[1] + traj[(k * T + s) * 2 + 1] * d] as [number, number]),
      })).sort((u, v) => v.p - u.p);
      const r = isBall ? this.meta.radii.ball : this.meta.radii.players;
      out.push({ id, isBall, modes: modes.slice(0, K), r50: r["0.5"], r90: r["0.9"] });
    }
    return out;
  }
}
