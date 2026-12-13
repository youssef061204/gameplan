/**
 * Live computer-vision source running in the browser on any <video> element: a shared tab or
 * screen (an authorised broadcast), a camera / capture card, an HLS or MP4 stream, or a file.
 *
 * Pipeline per processed frame: COCO-SSD detection (optionally 2x2 tiled for small players)
 * -> on-grass filter -> torso-colour team model (k-means, 3 clusters, smallest = other)
 * -> image-to-pitch homography (4-point manual calibration, or an uncalibrated linear map)
 * -> constant-velocity tracker with gated assignment, confirmation and occlusion coasting
 * -> touchline.gamestate/v1 frames. Coasted positions are flagged measured=false.
 */
import type { Feed, FeedStatus } from "./feeds";
import type { MatchInfo, Provenance, RawFrame } from "./schema";
import { applyH, dist2, greenFraction, kmeans, nearest, nms, torsoColor, type Box, type Mat3 } from "../vision";
import { TEAM_COLORS } from "./feeds";

type Detector = { detect: (img: HTMLCanvasElement, max?: number, minScore?: number) => Promise<{ bbox: number[]; class: string; score: number }[]> };
type Track = { id: number; x: number; y: number; vx: number; vy: number; t: number; hits: number; lastSeen: number; votes: number[]; conf: number };

let detectorPromise: Promise<Detector> | null = null;
export function loadDetector(base: "lite_mobilenet_v2" | "mobilenet_v2" = "lite_mobilenet_v2") {
  if (!detectorPromise) {
    detectorPromise = (async () => {
      const tf = await import("@tensorflow/tfjs");
      await tf.ready();
      const coco = await import("@tensorflow-models/coco-ssd");
      return (await coco.load({ base })) as unknown as Detector;
    })();
    detectorPromise.catch(() => { detectorPromise = null; });
  }
  return detectorPromise;
}

export const CALIB_PRESETS: Record<string, { label: string; pts: [number, number][] }> = {
  full: { label: "Whole pitch: the 4 corner flags", pts: [[-52.5, -34], [52.5, -34], [52.5, 34], [-52.5, 34]] },
  leftHalf: { label: "Left half: corner flags + halfway line ends", pts: [[-52.5, -34], [0, -34], [0, 34], [-52.5, 34]] },
  rightHalf: { label: "Right half: halfway line ends + corner flags", pts: [[0, -34], [52.5, -34], [52.5, 34], [0, 34]] },
  leftBox: { label: "Left penalty area: its 4 corners", pts: [[-52.5, -20.16], [-36, -20.16], [-36, 20.16], [-52.5, 20.16]] },
  rightBox: { label: "Right penalty area: its 4 corners", pts: [[36, -20.16], [52.5, -20.16], [52.5, 20.16], [36, 20.16]] },
};

export type VisionOverlay = { W: number; H: number; boxes: (Box & { team: number; track?: number })[]; ball: Box | null; wide: boolean };

export class VisionFeed implements Feed {
  kind: Provenance = "live-cv";
  label: string;
  H: Mat3 | null = null; //            image px (native video resolution) -> pitch metres
  tiles = 2;
  overlay: VisionOverlay | null = null;
  private stopped = false;
  private tracks: Track[] = [];
  private nextId = 1;
  private colors: number[][] = [];
  private centers: number[][] | null = null;
  private frames = 0;
  private ball: { x: number; y: number; vx: number; vy: number; t: number; seen: number } | null = null;
  private status: FeedStatus = { state: "idle", received: 0, dropped: 0, gaps: 0, latencyMs: null, fps: 0 };
  private stamps: number[] = [];
  private work = typeof document !== "undefined" ? document.createElement("canvas") : null;
  private tile = typeof document !== "undefined" ? document.createElement("canvas") : null;

  constructor(private video: HTMLVideoElement, label: string) { this.label = label; }

  start(onFrame: (f: RawFrame) => void, onInfo: (i: MatchInfo) => void, onStatus: (s: FeedStatus) => void) {
    this.stopped = false;
    this.status = { ...this.status, state: "connecting", message: "loading detector" };
    onStatus(this.status);
    onInfo({
      id: `cv-${Date.now()}`, title: this.label, source: "GamePlan in-browser computer vision (COCO-SSD + tracker)", hz: 0,
      pitch: { length: 105, width: 68 },
      teams: { home: { name: "Team A", color: TEAM_COLORS.home }, away: { name: "Team B", color: TEAM_COLORS.away } },
      attack: { home: {}, away: {} },
    });
    loadDetector().then((det) => {
      this.status = { ...this.status, state: "live", message: undefined };
      onStatus(this.status);
      let lastT = -1;
      const loop = async () => {
        if (this.stopped) return;
        const v = this.video;
        if (v.readyState >= 2 && !v.paused && v.currentTime !== lastT) {
          lastT = v.currentTime;
          const t0 = performance.now();
          try {
            const f = await this.process(det, v);
            if (f) {
              f.meta = { ...f.meta, latencyMs: performance.now() - t0 };
              onFrame(f);
              this.stamps.push(performance.now());
              while (this.stamps.length && performance.now() - this.stamps[0] > 2000) this.stamps.shift();
              this.status = { ...this.status, state: "live", received: this.status.received + 1, fps: this.stamps.length / 2, latencyMs: performance.now() - t0 };
              onStatus(this.status);
            }
          } catch (e) {
            const msg = String((e as Error)?.message ?? e);
            if (msg.includes("tainted") || (e as Error)?.name === "SecurityError") {
              this.status = { ...this.status, state: "error", message: "This stream's server does not allow pixel access (CORS). Share the tab or window playing it instead." };
              onStatus(this.status);
              return;
            }
            this.status.dropped++;
          }
        }
        setTimeout(loop, 15);
      };
      loop();
    }).catch((e) => { this.status = { ...this.status, state: "error", message: `detector failed to load: ${e}` }; onStatus(this.status); });
  }

  stop() { this.stopped = true; }

  private toPitch(px: number, py: number, W0: number, H0: number): [number, number] {
    if (this.H) {
      const p = applyH(this.H, px, py);
      return [Math.max(-60, Math.min(60, p[0])), Math.max(-40, Math.min(40, p[1]))];
    }
    return [(px / W0 - 0.5) * 105, (py / H0 - 0.5) * 68];
  }

  private async process(det: Detector, v: HTMLVideoElement): Promise<RawFrame | null> {
    const W0 = v.videoWidth, H0 = v.videoHeight;
    if (!W0) return null;
    const scale = Math.min(1, 1280 / W0);
    const W = Math.round(W0 * scale), Hh = Math.round(H0 * scale);
    const c = this.work!;
    c.width = W; c.height = Hh;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(v, 0, 0, W, Hh);
    const img = ctx.getImageData(0, 0, W, Hh).data;
    const wide = greenFraction(img, W, 0, 0, W, Hh, 6) > 0.22;
    const t = v.currentTime;
    if (!wide) {
      // close-up / replay / crowd shot: no pitch geometry to read. Coast tracks, emit nothing.
      this.overlay = { W, H: Hh, boxes: [], ball: null, wide: false };
      return null;
    }
    const dets: Box[] = [];
    const regions: [number, number, number, number][] = [];
    if (this.tiles === 1) regions.push([0, 0, W, Hh]);
    else {
      const ov = 0.12, tw = W / 2, th = Hh / 2;
      for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
        const x0 = Math.max(0, gx * tw - tw * ov), y0 = Math.max(0, gy * th - th * ov);
        regions.push([x0, y0, Math.min(W, (gx + 1) * tw + tw * ov) - x0, Math.min(Hh, (gy + 1) * th + th * ov) - y0]);
      }
    }
    const tl = this.tile!;
    for (const [rx, ry, rw, rh] of regions) {
      tl.width = Math.round(rw); tl.height = Math.round(rh);
      tl.getContext("2d")!.drawImage(c, rx, ry, rw, rh, 0, 0, tl.width, tl.height);
      const out = await det.detect(tl, 60, 0.28);
      for (const d of out) if (d.class === "person" || d.class === "sports ball") dets.push({ x: d.bbox[0] + rx, y: d.bbox[1] + ry, w: d.bbox[2], h: d.bbox[3], score: d.score, cls: d.class });
    }
    const persons = nms(dets.filter((d) => d.cls === "person"));
    const balls = nms(dets.filter((d) => d.cls === "sports ball"));
    const onPitch = persons.filter((b) => b.h < Hh * 0.4 && greenFraction(img, W, b.x - b.w * 0.3, b.y + b.h * 0.85, b.x + b.w * 1.3, b.y + b.h * 1.25, 1) > 0.3);
    const cols = onPitch.map((b) => torsoColor(img, W, b));
    cols.forEach((cc) => cc && this.colors.push(cc));
    if (this.colors.length > 900) this.colors.splice(0, this.colors.length - 900);
    this.frames++;
    if (this.colors.length >= 40 && (!this.centers || this.frames % 25 === 0)) {
      const km = kmeans(this.colors, 3, 12, this.centers ? [...this.centers] : undefined);
      let centers = km.sizes.map((n, i) => ({ n, i })).sort((a, b) => b.n - a.n).map((o) => km.centers[o.i]);
      if (this.centers) {
        const p = this.centers;
        if (dist2(centers[0], p[1]) + dist2(centers[1], p[0]) < dist2(centers[0], p[0]) + dist2(centers[1], p[1])) centers = [centers[1], centers[0], centers[2]];
      }
      this.centers = centers;
    }
    const obs = onPitch.map((b, i) => {
      const [x, y] = this.toPitch((b.x + b.w / 2) / scale, (b.y + b.h) / scale, W0, H0);
      let team = -1;
      if (this.centers && cols[i]) { const k = nearest(cols[i]!, this.centers); team = k < 2 ? k : 2; }
      return { x, y, team, box: b, score: b.score };
    });
    // --- tracking: predict, gated greedy assignment on predicted positions
    const gate = this.H ? 4 : 7;
    for (const tr of this.tracks) { const dt = t - tr.t; tr.x += tr.vx * dt; tr.y += tr.vy * dt; tr.t = t; }
    const pairs: { o: number; k: number; d: number }[] = [];
    obs.forEach((o, oi) => this.tracks.forEach((tr, k) => { const d = Math.hypot(tr.x - o.x, tr.y - o.y); if (d < gate) pairs.push({ o: oi, k, d }); }));
    pairs.sort((a, b) => a.d - b.d);
    const usedO = new Set<number>(), usedT = new Set<number>();
    const trackOf = new Map<number, number>();
    for (const p of pairs) {
      if (usedO.has(p.o) || usedT.has(p.k)) continue;
      usedO.add(p.o); usedT.add(p.k);
      const tr = this.tracks[p.k], o = obs[p.o];
      const dt = Math.max(0.04, t - tr.lastSeen);
      const nx = tr.x * 0.35 + o.x * 0.65, ny = tr.y * 0.35 + o.y * 0.65;
      tr.vx = tr.vx * 0.6 + ((nx - tr.x) / dt) * 0.4; tr.vy = tr.vy * 0.6 + ((ny - tr.y) / dt) * 0.4;
      const sp = Math.hypot(tr.vx, tr.vy);
      if (sp > 10) { tr.vx *= 10 / sp; tr.vy *= 10 / sp; }
      tr.x = nx; tr.y = ny; tr.hits++; tr.lastSeen = t; tr.conf = Math.min(1, tr.conf * 0.7 + o.score * 0.3 + 0.05);
      if (o.team >= 0) tr.votes[o.team]++;
      trackOf.set(p.o, tr.id);
    }
    obs.forEach((o, oi) => {
      if (usedO.has(oi)) return;
      const votes = [0, 0, 0];
      if (o.team >= 0) votes[o.team]++;
      const tr: Track = { id: this.nextId++, x: o.x, y: o.y, vx: 0, vy: 0, t, hits: 1, lastSeen: t, votes, conf: o.score * 0.6 };
      this.tracks.push(tr);
      trackOf.set(oi, tr.id);
    });
    this.tracks = this.tracks.filter((tr) => t - tr.lastSeen < 1.5 && t >= tr.lastSeen - 0.5);
    for (const tr of this.tracks) if (t - tr.lastSeen > 0) { tr.vx *= 0.9; tr.vy *= 0.9; tr.conf *= 0.85; }

    // --- ball: highest score detection, alpha-beta smoothing, coast for 0.6 s
    let ballOut: RawFrame["ball"] = null;
    const bb = balls[0];
    if (bb) {
      const [x, y] = this.toPitch((bb.x + bb.w / 2) / scale, (bb.y + bb.h / 2) / scale, W0, H0);
      const b = this.ball;
      if (b && t > b.t && Math.hypot(x - (b.x + b.vx * (t - b.t)), y - (b.y + b.vy * (t - b.t))) < 15) {
        const dt = t - b.t;
        this.ball = { x, y, vx: 0.5 * b.vx + 0.5 * (x - b.x) / dt, vy: 0.5 * b.vy + 0.5 * (y - b.y) / dt, t, seen: t };
      } else this.ball = { x, y, vx: 0, vy: 0, t, seen: t };
      ballOut = { x, y, measured: true, conf: bb.score };
    } else if (this.ball && t - this.ball.seen < 0.6) {
      const dt = t - this.ball.t;
      ballOut = { x: this.ball.x + this.ball.vx * dt, y: this.ball.y + this.ball.vy * dt, measured: false, conf: 0.3 };
    }

    this.overlay = { W, H: Hh, wide, ball: bb ?? null, boxes: obs.map((o, i) => ({ ...o.box, team: o.team, track: trackOf.get(i) })) };
    const agents: RawFrame["agents"] = this.tracks.filter((tr) => tr.hits >= 3).map((tr) => {
      const v = tr.votes;
      const tot = v[0] + v[1] + v[2];
      const best = v.indexOf(Math.max(...v));
      // the third colour cluster (referees, keepers) is left "unknown": a kit colour is not an identity
      const team = tot < 2 ? "unknown" : best === 0 ? "home" : best === 1 ? "away" : "unknown";
      return { id: `T${tr.id}`, team, x: tr.x, y: tr.y, conf: Math.round(tr.conf * 100) / 100, measured: tr.lastSeen === t, jersey: null };
    });
    return { t, period: 1, agents, ball: ballOut, meta: { calibrated: !!this.H, detector: `coco-ssd lite, ${this.tiles === 2 ? "4 tiles" : "full frame"}` } };
  }
}
