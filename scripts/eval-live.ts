/**
 * Evaluates the deployed live engine (the same TypeScript the browser runs) on the held-out
 * Metrica game 2, fed frame by frame with no lookahead, against the provider's annotations.
 *
 *   npx tsx scripts/eval-live.ts          -> pipeline/touchline/results/live_eval.json
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { LiveEngine } from "../lib/touchline/engine";
import { decodeChunk, metricaInfo, type MetricaMeta } from "../lib/touchline/feeds";
import { Forecaster, passFeatures, passOptions, passProb, pitchControl, type PassModelJSON, type XT } from "../lib/touchline/models";
import { simulatePass } from "../lib/touchline/simulate";

const ROOT = join(__dirname, "..");
const DATA = join(ROOT, "public", "data", "touchline");
const GAME = Number(process.argv[2] ?? 2);
const meta: MetricaMeta = JSON.parse(readFileSync(join(DATA, `g${GAME}`, "meta.json"), "utf8"));
const info = metricaInfo(meta);
const passModel: PassModelJSON = JSON.parse(readFileSync(join(DATA, "pass_model.json"), "utf8"));
const xt: XT = JSON.parse(readFileSync(join(DATA, "xt.json"), "utf8"));

function auc(p: number[], y: number[]) {
  const pos = p.filter((_, i) => y[i] === 1), neg = p.filter((_, i) => y[i] === 0);
  let s = 0;
  for (const a of pos) for (const b of neg) s += a > b ? 1 : a === b ? 0.5 : 0;
  return s / (pos.length * neg.length);
}
const brier = (p: number[], y: number[]) => p.reduce((s, v, i) => s + (v - y[i]) ** 2, 0) / p.length;
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const r3 = (v: number) => Math.round(v * 1000) / 1000;

const engine = new LiveEngine(info, "simulated-live");
const ingestMs: number[] = [];
const t0 = performance.now();
const snapshots = new Map<number, number>(); // annotated event index -> engine frame index at ingest time
const passEv = meta.events.filter((e) => e.type === "PASS" || e.type === "BALL LOST");
let ev = 0;
for (let k = 0; k < meta.chunks; k++) {
  const buf = readFileSync(join(DATA, `g${GAME}`, `c${k}.bin`));
  const frames = decodeChunk(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), meta, k);
  for (const f of frames) {
    const a = performance.now();
    engine.ingest(f, a);
    ingestMs.push(performance.now() - a);
    // record the engine frame at each annotated pass start, while the future is still unknown
    while (ev < passEv.length && passEv[ev].t <= f.t) { snapshots.set(ev, engine.length - 1); ev++; }
  }
}
const wall = (performance.now() - t0) / 1000;

// ---------------------------------------------------------------- event detection vs annotations
const ann = meta.events;
function matchEvents(det: { t: number; team: string; from?: string | null }[], gt: { t: number; team: string; from: string | null }[], tol: number, sameFrom: boolean) {
  const used = new Set<number>();
  let tp = 0;
  for (const g of gt) {
    let best = -1, bd = tol + 1e-9;
    det.forEach((d, i) => {
      if (used.has(i) || d.team !== g.team) return;
      if (sameFrom && d.from !== g.from) return;
      const dt = Math.abs(d.t - g.t);
      if (dt <= bd) { bd = dt; best = i; }
    });
    if (best >= 0) { used.add(best); tp++; }
  }
  const precision = det.length ? tp / det.length : 0, recall = gt.length ? tp / gt.length : 0;
  return { gt: gt.length, detected: det.length, tp, precision: r3(precision), recall: r3(recall), f1: r3(precision + recall ? (2 * precision * recall) / (precision + recall) : 0) };
}
const D = engine.events;
const gtPass = ann.filter((e) => e.type === "PASS").map((e) => ({ t: e.t, team: e.team, from: e.from }));
const gtShot = ann.filter((e) => e.type === "SHOT").map((e) => ({ t: e.t, team: e.team, from: e.from }));
const gtTurn = ann.filter((e) => e.type === "RECOVERY").map((e) => ({ t: e.t, team: e.team, from: e.from }));
const detection = {
  passes_completed: matchEvents(D.filter((d) => d.kind === "pass"), gtPass, 1.0, true),
  passes_completed_any_player: matchEvents(D.filter((d) => d.kind === "pass"), gtPass, 1.0, false),
  shots: matchEvents(D.filter((d) => d.kind === "shot"), gtShot, 2.0, false),
  possession_changes: matchEvents(D.filter((d) => d.kind === "possession-change"), gtTurn, 2.0, false),
  note: "Greedy one-to-one matching, same team; passes also require the same passer (±1.0 s on pass start). Possession changes are matched to provider RECOVERY events (±2 s). Pressing, counters and progressive runs have no labels in this dataset and are not evaluated.",
};

// possession classification at annotated on-ball events
let posOk = 0, posN = 0;
for (const e of ann) {
  if (!["PASS", "BALL LOST", "SHOT"].includes(e.type)) continue;
  const i = engine.indexAt(e.t + 0.05);
  const f = engine.frameAt(i);
  if (!f.possession.team) continue;
  posN++;
  if (f.possession.team === e.team) posOk++;
}

// ---------------------------------------------------------------- pitch control + pass models on real passes
const pcAtDest: number[] = [];
const sim = { p: [] as number[], y: [] as number[] }, pm = { p: [] as number[], y: [] as number[] };
const pcMs: number[] = [];
const failSubs = new Set(["INTERCEPTION", "", "CROSS-INTERCEPTION", "HEAD", "HEAD-INTERCEPTION", "CROSS", "GOAL KICK", "CLEARANCE", "HEAD-CLEARANCE"]);
passEv.forEach((e, k) => {
  if (k % 2) return; // every other pass keeps the run short
  const i = snapshots.get(k);
  if (i === undefined || e.sx === null || e.ex === null || !e.from) return;
  if (e.type === "BALL LOST" && !failSubs.has(e.sub)) return;
  const f = engine.frameAt(i);
  const passer = f.agents.find((a) => a.id === e.from);
  if (!passer) return;
  const team = e.team as "home" | "away";
  const dir = engine.attackDir(team, f.period);
  const fr = { ...f, possession: { ...f.possession, team, playerId: e.from } };
  if (e.type === "PASS" && pcMs.length < 400) {
    const pc = pitchControl(fr, info, 32, 21);
    pcMs.push(pc.ms);
    const ci = Math.min(31, Math.max(0, Math.floor(((e.ex + 52.5) / 105) * 32)));
    const cj = Math.min(20, Math.max(0, Math.floor(((e.ey! + 34) / 68) * 21)));
    const ph = pc.home[cj * 32 + ci];
    pcAtDest.push(team === "home" ? ph : 1 - ph);
  }
  // intended receiver: annotated for completed passes, best-aligned teammate for failed ones
  const mates = f.agents.filter((a) => a.team === team && a.id !== e.from);
  let tgt = e.type === "PASS" ? mates.find((a) => a.id === e.to) : undefined;
  if (!tgt) {
    const ux = e.ex - passer.x, uy = e.ey! - passer.y, un = Math.hypot(ux, uy) || 1;
    let bs = -1e9;
    for (const m of mates) { const vx = m.x - passer.x, vy = m.y - passer.y, d = Math.hypot(vx, vy) || 1; const s = (vx * ux + vy * uy) / (d * un) - 0.004 * d; if (s > bs) { bs = s; tgt = m; } }
  }
  if (!tgt) return;
  const y = e.type === "PASS" ? 1 : 0;
  const r = simulatePass(fr, info, xt, e.from, tgt.id, dir, 120, 1000 + k);
  sim.p.push(r.completion); sim.y.push(y);
  const R = (a: { x: number; y: number }): [number, number] => [a.x * dir, a.y * dir];
  const opp = f.agents.filter((a) => a.team !== team && (a.team === "home" || a.team === "away")).map(R);
  pm.p.push(passProb(passModel, passFeatures(passModel, R(passer), R(tgt), opp))); pm.y.push(y);
});
void passOptions;

// ---------------------------------------------------------------- forecaster latency in JS
let fcMs: number | null = null;
const fmJson = join(DATA, "forecast_model.json");
if (existsSync(fmJson)) {
  const fm = JSON.parse(readFileSync(fmJson, "utf8"));
  const bin = readFileSync(join(DATA, "forecast_model.bin"));
  const fc = new Forecaster(fm, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  const i = Math.floor(engine.length / 2);
  const now = engine.timeAt(i);
  const samples = Array.from({ length: fm.H }, (_, k) => { const m = engine.positionsNear(now - (fm.H - 1 - k) * fm.dt); const out = new Map(m); if (m.ball) out.set("__ball", m.ball); return out; });
  const teams = new Map(engine.frameAt(i).agents.filter((a) => a.team === "home" || a.team === "away").map((a) => [a.id, a.team as "home" | "away"]));
  const runs: number[] = [];
  for (let r = 0; r < 30; r++) { const a = performance.now(); fc.predict(samples, teams, (t) => engine.attackDir(t, 1)); runs.push(performance.now() - a); }
  fcMs = r3(pct(runs.slice(5), 0.5));
}

const out = {
  game: meta.id, split: meta.split, frames: engine.length, hz: meta.hz,
  throughput: { wall_s: r3(wall), frames_per_s: Math.round(engine.length / wall), ingest_ms_mean: r3(ingestMs.reduce((s, v) => s + v, 0) / ingestMs.length), ingest_ms_p95: r3(pct(ingestMs, 0.95)), ingest_ms_p99: r3(pct(ingestMs, 0.99)) },
  detection,
  possession_accuracy: { n: posN, accuracy: r3(posOk / Math.max(1, posN)), note: "Engine's possessing team vs the team of the annotated on-ball event (PASS / BALL LOST / SHOT), at the event frame." },
  pitch_control: { n: pcAtDest.length, mean_control_at_completed_pass_destination: r3(pcAtDest.reduce((s, v) => s + v, 0) / pcAtDest.length), share_above_half: r3(pcAtDest.filter((v) => v > 0.5).length / pcAtDest.length), ms_p50: r3(pct(pcMs, 0.5)), ms_p95: r3(pct(pcMs, 0.95)), grid: "32x21" },
  pass_outcome: {
    n: sim.y.length, completion_rate: r3(sim.y.reduce((s, v) => s + v, 0) / sim.y.length),
    simulator: { auc: r3(auc(sim.p, sim.y)), brier: r3(brier(sim.p, sim.y)), mean_pred: r3(sim.p.reduce((s, v) => s + v, 0) / sim.p.length) },
    pass_model_js: { auc: r3(auc(pm.p, pm.y)), brier: r3(brier(pm.p, pm.y)) },
    note: "Held-out passes (every other one). Simulator = 120 stochastic rollouts per pass from the observed state; intended receiver as annotated (completed) or best-aligned teammate (failed).",
  },
  forecast_js_ms_per_frame: fcMs,
  counts: Object.fromEntries(["pass", "pass-failed", "possession-change", "shot", "interception", "tackle", "press", "counter", "progressive-run"].map((k) => [k, D.filter((d) => d.kind === k).length])),
};
writeFileSync(join(ROOT, "pipeline", "touchline", "results", `live_eval${GAME === 2 ? "" : `_g${GAME}`}.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
