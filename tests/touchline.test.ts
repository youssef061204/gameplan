import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LiveEngine } from "../lib/touchline/engine";
import { decodeChunk, metricaInfo, type MetricaMeta } from "../lib/touchline/feeds";
import { agentFeatures, Forecaster, passFeatures, passProb, pitchControl, type PassModelJSON } from "../lib/touchline/models";
import { parseRawFrame, type MatchInfo, type RawFrame } from "../lib/touchline/schema";
import { mulberry32, reachTime, simulatePass } from "../lib/touchline/simulate";
import { ask } from "../lib/touchline/analyst";
import { applyH, homography } from "../lib/vision";

const DATA = join(__dirname, "..", "public", "data", "touchline");
const buf = (p: string) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const meta: MetricaMeta = JSON.parse(readFileSync(join(DATA, "g2", "meta.json"), "utf8"));
const info = metricaInfo(meta);
const frames = [0, 1, 2].flatMap((k) => decodeChunk(buf(join(DATA, "g2", `c${k}.bin`)), meta, k));

const INFO: MatchInfo = { id: "t", title: "t", source: "test", hz: 10, pitch: { length: 105, width: 68 }, teams: { home: { name: "H", color: "#f00" }, away: { name: "A", color: "#00f" } }, attack: { home: { "1": 1 }, away: { "1": -1 } } };

describe("schema", () => {
  it("rejects malformed frames and sanitises agents", () => {
    expect(parseRawFrame(null)).toBeNull();
    expect(parseRawFrame({ t: "x", agents: [] })).toBeNull();
    const f = parseRawFrame({ t: 1, agents: [{ id: "a", team: "home", x: 1, y: 2 }, { id: "b", x: NaN, y: 0 }, { id: "c", team: "pirates", x: 0, y: 0, conf: 7 }], ball: { x: 1, y: Infinity } });
    expect(f!.agents.map((a) => a.id)).toEqual(["a", "c"]);
    expect(f!.agents[1].team).toBe("unknown");
    expect(f!.agents[1].conf).toBe(1);
    expect(f!.ball).toBeNull();
  });
});

describe("data decoding", () => {
  it("decodes 10 Hz chunks into metric frames", () => {
    expect(frames.length).toBe(1800);
    expect(frames[10].t).toBeCloseTo(1.0, 5);
    for (const f of frames.slice(0, 50)) for (const a of f.agents) { expect(Math.abs(a.x)).toBeLessThan(60); expect(Math.abs(a.y)).toBeLessThan(40); }
    expect(frames[0].agents.length).toBe(22);
  });
});

describe("live engine", () => {
  it("is causal: frame i is identical whether or not later frames were ingested", () => {
    const a = new LiveEngine(info, "simulated-live");
    const b = new LiveEngine(info, "simulated-live");
    frames.slice(0, 600).forEach((f) => a.ingest(f, 0));
    frames.forEach((f) => b.ingest(f, 0));
    for (const i of [5, 120, 599]) expect(JSON.stringify(b.frameAt(i))).toBe(JSON.stringify(a.frameAt(i)));
    // events detected up to t are the same for the shorter run
    const t = a.liveT - 3;
    expect(b.eventsUntil(t).filter((e) => e.t <= t - 2).length).toBeGreaterThanOrEqual(a.eventsUntil(t - 2).length);
  });

  it("drops out-of-order frames and derives velocity", () => {
    const e = new LiveEngine(INFO, "live-feed");
    const mk = (t: number, x: number): RawFrame => ({ t, period: 1, agents: [{ id: "p", team: "home", x, y: 0 }], ball: null });
    e.ingest(mk(0, 0)); e.ingest(mk(1, 5)); e.ingest(mk(0.5, 99));
    expect(e.length).toBe(2);
    expect(e.frameAt(1).agents[0].vx).toBeGreaterThan(3);
  });

  it("detects a completed pass between teammates", () => {
    const e = new LiveEngine(INFO, "live-feed");
    const ag = [{ id: "a", team: "home" as const, x: 0, y: 0 }, { id: "b", team: "home" as const, x: 20, y: 0 }, { id: "z", team: "away" as const, x: 10, y: 20 }];
    let t = 0;
    for (let k = 0; k < 5; k++) e.ingest({ t: (t += 0.1), period: 1, agents: ag, ball: { x: 0.5, y: 0, measured: true } });
    for (let k = 1; k <= 13; k++) e.ingest({ t: (t += 0.1), period: 1, agents: ag, ball: { x: 0.5 + k * 1.5, y: 0, measured: true } });
    for (let k = 0; k < 5; k++) e.ingest({ t: (t += 0.1), period: 1, agents: ag, ball: { x: 19.6, y: 0, measured: true } });
    const passes = e.events.filter((x) => x.kind === "pass");
    expect(passes.length).toBe(1);
    expect(passes[0]).toMatchObject({ from: "a", to: "b", team: "home" });
  });
});

describe("forecaster parity with PyTorch", () => {
  const fx = JSON.parse(readFileSync(join(__dirname, "fixtures", "forecast_parity.json"), "utf8"));
  const fm = JSON.parse(readFileSync(join(DATA, "forecast_model.json"), "utf8"));
  const fc = new Forecaster(fm, buf(join(DATA, "forecast_model.bin")));

  it("network output matches the trained model", () => {
    fx.x.forEach((x: number[], k: number) => {
      const out = fc.run(Float32Array.from(x));
      const ref = (fx.traj[k] as number[][][]).flat(2);
      let maxErr = 0;
      ref.forEach((v, i) => { maxErr = Math.max(maxErr, Math.abs(v - out.traj[i])); });
      expect(maxErr).toBeLessThan(1e-3);
      (fx.logit[k] as number[]).forEach((v, i) => expect(out.logit[i]).toBeCloseTo(v, 3));
    });
  });

  it("feature construction matches features.py", () => {
    const hist = (fx.features.hist as (number | null)[][][]).map((r) => r.map((p) => [p[0] ?? NaN, p[1] ?? NaN]));
    for (const row of fx.features.rows) {
      const isBall = row.a === fx.features.team.length;
      const f = agentFeatures(hist, fx.features.team, isBall, row.a, row.dirn);
      (row.x as number[]).forEach((v, i) => expect(f[i]).toBeCloseTo(v, 4));
    }
  });
});

describe("pitch control", () => {
  it("is symmetric under mirroring and favours the nearer team", () => {
    const f = { i: 0, t: 0, period: 1, provenance: "live-feed" as const, receivedAt: 0, ball: { x: 0, y: 0, vx: 0, vy: 0, measured: true, conf: 1 }, possession: { team: "home" as const, playerId: null, prob: { home: 1, away: 0 } },
      agents: [{ id: "h", team: "home" as const, x: -20, y: 0 }, { id: "a", team: "away" as const, x: 20, y: 0 }].map((a) => ({ ...a, vx: 0, vy: 0, ax: 0, ay: 0, speed: 0, heading: 0 })) };
    const pc = pitchControl(f, INFO, 32, 21);
    const at = (i: number, j: number) => pc.home[j * 32 + i];
    expect(at(4, 10)).toBeGreaterThan(0.9);
    expect(at(27, 10)).toBeLessThan(0.1);
    expect(at(10, 10) + at(21, 10)).toBeCloseTo(1, 1);
  });
});

describe("pass model and simulator", () => {
  const pm: PassModelJSON = JSON.parse(readFileSync(join(DATA, "pass_model.json"), "utf8"));
  const xt = JSON.parse(readFileSync(join(DATA, "xt.json"), "utf8"));
  it("an open short pass beats a pass through a crowded lane", () => {
    const open = passProb(pm, passFeatures(pm, [0, 0], [10, 0], [[0, 25], [30, -20]]));
    const blocked = passProb(pm, passFeatures(pm, [0, 0], [30, 0], [[10, 0.5], [20, -0.5], [29, 1]]));
    expect(open).toBeGreaterThan(0.85);
    expect(blocked).toBeLessThan(open - 0.3);
  });
  it("respects acceleration limits", () => {
    const a = { x: 0, y: 0, vx: 0, vy: 0 };
    expect(reachTime(a, 3.5, 0, 0, 7)).toBeCloseTo(1, 3); // 3.5 m: accelerating to 7 m/s takes 1 s
    expect(reachTime(a, 7, 0, 0, 7)).toBeCloseTo(1.5, 3); // then 3.5 m more at top speed
    expect(reachTime(a, 30, 0, 0.7, 7)).toBeGreaterThan(0.7 + 30 / 7);
  });
  it("is deterministic for a seed and samples are in [0,1)", () => {
    const r = mulberry32(3);
    for (let k = 0; k < 100; k++) { const v = r(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
    const e = new LiveEngine(info, "simulated-live");
    frames.slice(0, 400).forEach((f) => e.ingest(f, 0));
    const f = e.frameAt(399);
    const holder = f.agents.find((a) => a.team === "home")!;
    const mate = f.agents.find((a) => a.team === "home" && a.id !== holder.id)!;
    const fr = { ...f, possession: { ...f.possession, team: "home" as const, playerId: holder.id } };
    const s1 = simulatePass(fr, info, xt, holder.id, mate.id, 1, 100, 42);
    const s2 = simulatePass(fr, info, xt, holder.id, mate.id, 1, 100, 42);
    expect(s1.counts).toEqual(s2.counts);
    expect(Object.values(s1.counts).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe("analyst", () => {
  it("answers only from engine data and never looks past `now`", () => {
    const e = new LiveEngine(info, "simulated-live");
    frames.forEach((f) => e.ingest(f, 0));
    const a = ask("Who has covered the most distance?", { engine: e, now: e.liveT });
    expect(a.tool).toContain("distance");
    expect(a.evidence.length).toBeGreaterThan(0);
    const future = ask("What happened at minute 80?", { engine: e, now: e.liveT });
    expect(future.text).toContain("has not been played yet");
  });
});

describe("homography", () => {
  it("maps calibration points exactly", () => {
    const src: [number, number][] = [[100, 50], [900, 60], [1000, 600], [50, 580]];
    const dst: [number, number][] = [[-52.5, -34], [52.5, -34], [52.5, 34], [-52.5, 34]];
    const H = homography(src, dst)!;
    src.forEach((p, i) => { const q = applyH(H, p[0], p[1]); expect(q[0]).toBeCloseTo(dst[i][0], 4); expect(q[1]).toBeCloseTo(dst[i][1], 4); });
  });
});
