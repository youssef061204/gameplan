import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backwards, guessHalves, onPitch, prepare, readTrack, running, smooth, teamReport, toCsv, type Fix } from "@/lib/watch/report";

const sum = (d: number[], k = 1) => { let s = 0; return d.map((v) => (s += v) / k); };
const example = JSON.parse(readFileSync("public/data/watch-example.json", "utf8"));
const players = example.files.map((f: { name: string; t: number[]; lat: number[]; lon: number[] }) => {
  const [t, lat, lon] = [sum(f.t), sum(f.lat, 1e6), sum(f.lon, 1e6)];
  return { name: f.name, fixes: t.map((v, i) => ({ t: v, lat: lat[i], lon: lon[i] })) };
});
const tracks = prepare(players);
const iso = (s: number) => new Date(Date.UTC(2026, 4, 2, 14, 0, s)).toISOString();
const line = Array.from({ length: 90 }, (_, i) => ({ time: iso(i), lat: 43.66 + i * 1e-5, lon: -79.39 }));

describe("reading files", () => {
  it("reads the same track from GPX, TCX and CSV", () => {
    const gpx = `<gpx>${line.map((p) => `<trkpt lon="${p.lon}" lat="${p.lat}"><ele>1</ele><time>${p.time}</time></trkpt>`).join("\n")}</gpx>`;
    const tcx = line.map((p) => `<Trackpoint><Time>${p.time}</Time><Position><LatitudeDegrees>${p.lat}</LatitudeDegrees><LongitudeDegrees>${p.lon}</LongitudeDegrees></Position></Trackpoint>`).join("");
    const csv = ["time,lat,lon", ...line.map((p) => `${p.time},${p.lat},${p.lon}`)].join("\r\n");
    expect(readTrack(gpx)).toHaveLength(90);
    expect(readTrack(tcx)).toEqual(readTrack(gpx));
    expect(readTrack(csv)).toEqual(readTrack(gpx));
  });
  it("explains files it cannot use", () => {
    expect(() => readTrack("hello")).toThrow(/less than a minute/);
    expect(() => readTrack('<trkpt lat="1" lon="2"></trkpt>')).toThrow(/no times/);
  });
});

describe("running", () => {
  const steady = (v: number, n: number) => Array.from({ length: n }, (_, i) => ({ t: i, x: v * i, y: 0, v }));
  it("measures a steady run", () => {
    const r = running(smooth(steady(3, 300)), [{ start: 0, end: 299 }]);
    expect(r.distance).toBeGreaterThan(299 * 3 * 0.97);
    expect(r.distance).toBeLessThan(299 * 3 * 1.01);
  });
  it("counts a sprint by its time above the line, however often it is sampled", () => {
    const burst = (step: number, peak: number) =>
      Array.from({ length: 20 / step + 1 }, (_, i) => ({ t: i * step, x: 0, y: 0, v: Math.max(0, peak - Math.abs(i * step - 10)) }));
    for (const step of [0.1, 1]) {
      expect(running([burst(step, 8)], [{ start: 0, end: 20 }]).sprints).toBe(1);
      expect(running([burst(step, 7.3)], [{ start: 0, end: 20 }]).sprints).toBe(0);
    }
  });
});

describe("the report", () => {
  it("finds the real pitch and sensible totals", () => {
    const r = teamReport(tracks, example.halves);
    expect(Math.abs(r.pitch.length - 105)).toBeLessThan(4);
    expect(Math.abs(r.pitch.width - 68)).toBeLessThan(4);
    const ten = r.players.find((p) => p.name === "Player 5")!;
    expect(ten.distance).toBeGreaterThan(11000);
    expect(ten.distance).toBeLessThan(12500);
    for (const p of r.players) expect(p.heat.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it("puts the keeper at the left", () => {
    const flip = backwards(teamReport(tracks, example.halves).players);
    expect(backwards(teamReport(tracks, example.halves, flip).players)).toBe(false);
  });
  it("guesses half-time within a few minutes", () => {
    const g = guessHalves(tracks);
    expect(g).toHaveLength(2);
    expect(Math.abs(g[0].end - example.halves[0].end)).toBeLessThan(180);
    expect(Math.abs(g[1].start - example.halves[1].start)).toBeLessThan(180);
  });
  it("counts only the minutes a substitute was on", () => {
    expect(onPitch([{ start: 0, end: 2700 }, { start: 3600, end: 6300 }], { on: 60 })).toEqual([{ start: 3600, end: 2700 }, { start: 4500, end: 6300 }]);
    const r = teamReport(tracks, example.halves, false, [undefined, { off: 30 }]);
    expect(r.players[1].minutes).toBeCloseTo(30, 0);
  });
  it("writes a spreadsheet that cannot run a file name as a formula", () => {
    const [p] = teamReport(tracks, example.halves).players;
    expect(toCsv([{ ...p, name: '=cmd "x"' }])).toContain(`"'=cmd ""x"""`);
  });
  it("copes with an empty stretch", () => {
    const fixes: Fix[] = players[1].fixes;
    expect(teamReport(prepare([{ name: "a", fixes }]), [{ start: 0, end: 1000 }, { start: 90000, end: 99000 }]).players[0].fade).toBeNull();
  });
});
