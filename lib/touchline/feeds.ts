/**
 * Live sources. Every feed pushes RawFrames to the engine in order and never exposes a frame
 * before its time: the simulated-live feed fetches 60 s chunks on demand and releases frames
 * on a wall clock, exactly as a live tracking provider would.
 */
import { parseRawFrame, type MatchInfo, type Provenance, type RawFrame } from "./schema";

export type FeedStatus = {
  state: "idle" | "connecting" | "live" | "buffering" | "paused" | "ended" | "error" | "reconnecting";
  message?: string;
  received: number;
  dropped: number;
  gaps: number;
  latencyMs: number | null;
  fps: number;
};

export interface Feed {
  kind: Provenance;
  label: string;
  start(onFrame: (f: RawFrame) => void, onInfo: (i: MatchInfo) => void, onStatus: (s: FeedStatus) => void): void;
  stop(): void;
  setSpeed?(s: number): void;
  setPaused?(p: boolean): void;
}

export const TEAM_COLORS = { home: "#f43f5e", away: "#38bdf8" };

type MetricaMeta = {
  id: string; title: string; source: string; hz: number; chunkSeconds: number; chunks: number; frames: number;
  pitch: { length: number; width: number }; half2Frame: number;
  players: { id: string; team: "home" | "away"; jersey: number }[];
  goalkeepers: { home: string; away: string };
  attack: { home: Record<string, number>; away: Record<string, number> };
  split: string;
  events: { t: number; t1: number; team: string; type: string; sub: string; from: string | null; to: string | null; sx: number | null; sy: number | null; ex: number | null; ey: number | null }[];
};
export type { MetricaMeta };

export async function loadMetricaMeta(game: number, base = "/data/touchline"): Promise<MetricaMeta> {
  const r = await fetch(`${base}/g${game}/meta.json`);
  if (!r.ok) throw new Error(`meta ${r.status}`);
  return r.json();
}

export function metricaInfo(m: MetricaMeta): MatchInfo {
  return {
    id: m.id, title: m.title, source: m.source, pitch: m.pitch, hz: m.hz,
    teams: { home: { name: "Home", color: TEAM_COLORS.home }, away: { name: "Away", color: TEAM_COLORS.away } },
    attack: m.attack, goalkeepers: m.goalkeepers,
  };
}

/** Decode one 60 s chunk into RawFrames. */
export function decodeChunk(buf: ArrayBuffer, meta: MetricaMeta, chunk: number): RawFrame[] {
  const S = meta.players.length + 1;
  const n = Math.round(buf.byteLength / (1 + S * 4));
  const per = new Int8Array(buf, 0, n);
  const dv = new DataView(buf, n);
  const out: RawFrame[] = [];
  const f0 = chunk * meta.chunkSeconds * meta.hz;
  for (let k = 0; k < n; k++) {
    const agents: RawFrame["agents"] = [];
    const base = k * S * 4;
    for (let s = 0; s < S - 1; s++) {
      const x = dv.getInt16(base + s * 4, true), y = dv.getInt16(base + s * 4 + 2, true);
      if (x === -32768 || y === -32768) continue;
      const p = meta.players[s];
      agents.push({ id: p.id, team: p.team, jersey: p.jersey, x: x / 100, y: y / 100, conf: 1, measured: true });
    }
    const bx = dv.getInt16(base + (S - 1) * 4, true), by = dv.getInt16(base + (S - 1) * 4 + 2, true);
    out.push({
      t: (f0 + k) / meta.hz, period: per[k], agents,
      ball: bx === -32768 ? null : { x: bx / 100, y: by / 100, measured: true, conf: 1 },
    });
  }
  return out;
}

/** Simulated live: prerecorded provider tracking released frame by frame on a wall clock. */
export class MetricaReplayFeed implements Feed {
  kind: Provenance = "simulated-live";
  label: string;
  private meta: MetricaMeta | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private clock = 0; //       simulated match seconds released so far
  private speed = 1;
  private paused = false;
  private chunks = new Map<number, RawFrame[] | "loading">();
  private next = 0; //        index of next frame to release (global 10 Hz index)
  private status: FeedStatus = { state: "idle", received: 0, dropped: 0, gaps: 0, latencyMs: null, fps: 0 };
  private lastWall = 0;
  private emitted: number[] = [];

  constructor(private game: number, private startAt = 0, private base = "/data/touchline") {
    this.label = `Metrica sample game ${game}`;
    this.clock = startAt;
  }

  get metaData() { return this.meta; }

  start(onFrame: (f: RawFrame) => void, onInfo: (i: MatchInfo) => void, onStatus: (s: FeedStatus) => void) {
    this.status = { ...this.status, state: "connecting" };
    onStatus(this.status);
    loadMetricaMeta(this.game, this.base).then((m) => {
      this.meta = m;
      onInfo(metricaInfo(m));
      this.next = Math.floor(this.startAt * m.hz);
      this.lastWall = performance.now();
      this.timer = setInterval(() => this.tick(onFrame, onStatus), 50);
    }).catch((e) => { this.status = { ...this.status, state: "error", message: String(e) }; onStatus(this.status); });
  }

  private chunk(k: number) {
    const m = this.meta!;
    if (k >= m.chunks || this.chunks.has(k)) return;
    this.chunks.set(k, "loading");
    fetch(`${this.base}/g${this.game}/c${k}.bin`).then((r) => r.arrayBuffer()).then((b) => this.chunks.set(k, decodeChunk(b, m, k)))
      .catch(() => this.chunks.delete(k));
  }

  private tick(onFrame: (f: RawFrame) => void, onStatus: (s: FeedStatus) => void) {
    const m = this.meta!;
    const now = performance.now();
    const dt = (now - this.lastWall) / 1000;
    this.lastWall = now;
    const per = m.chunkSeconds * m.hz;
    if (this.next >= m.frames) {
      if (this.status.state !== "ended") { this.status = { ...this.status, state: "ended", message: "Full time" }; onStatus(this.status); }
      return;
    }
    const k = Math.floor(this.next / per);
    this.chunk(k);
    if ((this.next % per) > per / 2) this.chunk(k + 1);
    const c = this.chunks.get(k);
    if (!c || c === "loading") {
      if (this.status.state !== "buffering") { this.status = { ...this.status, state: "buffering" }; onStatus(this.status); }
      return; // the clock does not advance while buffering, like a real player
    }
    if (this.paused) { if (this.status.state !== "paused") { this.status = { ...this.status, state: "paused" }; onStatus(this.status); } return; }
    this.clock += dt * this.speed;
    let n = 0;
    while (this.next < m.frames && this.next / m.hz <= this.clock) {
      const kk = Math.floor(this.next / per);
      const ck = this.chunks.get(kk);
      if (!ck || ck === "loading") { this.chunk(kk); break; }
      const f = ck[this.next - kk * per];
      if (f) { onFrame(f); n++; this.emitted.push(now); }
      this.next++;
      if (n > 400) { this.clock = this.next / m.hz; break; } // never burst more than 40 s of play
    }
    // free chunks well behind the release point
    for (const key of this.chunks.keys()) if (key < k - 1) this.chunks.delete(key);
    while (this.emitted.length && now - this.emitted[0] > 1000) this.emitted.shift();
    this.status = { ...this.status, state: "live", received: this.status.received + n, fps: this.emitted.length, latencyMs: 0 };
    if (n) onStatus(this.status);
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  setSpeed(s: number) { this.speed = s; }
  setPaused(p: boolean) { this.paused = p; this.lastWall = performance.now(); }
}

/** External live feed over WebSocket (e.g. pipeline/touchline/live_server.py on a GPU). */
export class WebSocketFeed implements Feed {
  kind: Provenance = "live-feed";
  label: string;
  private ws: WebSocket | null = null;
  private stopped = false;
  private retry = 0;
  private status: FeedStatus = { state: "idle", received: 0, dropped: 0, gaps: 0, latencyMs: null, fps: 0 };
  private lastT: number | null = null;
  private stamps: number[] = [];

  constructor(private url: string) { this.label = url; }

  start(onFrame: (f: RawFrame) => void, onInfo: (i: MatchInfo) => void, onStatus: (s: FeedStatus) => void) {
    this.stopped = false;
    const connect = () => {
      this.status = { ...this.status, state: this.retry ? "reconnecting" : "connecting" };
      onStatus(this.status);
      let ws: WebSocket;
      try { ws = new WebSocket(this.url); } catch (e) { this.status = { ...this.status, state: "error", message: String(e) }; onStatus(this.status); return; }
      this.ws = ws;
      ws.onopen = () => { this.retry = 0; this.status = { ...this.status, state: "live", message: undefined }; onStatus(this.status); };
      ws.onmessage = (ev) => {
        let msg: unknown;
        try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch { this.status.dropped++; return; }
        const o = msg as Record<string, unknown>;
        if (o && o.type === "info" && o.match) { onInfo(o.match as MatchInfo); return; }
        const f = parseRawFrame(o && o.type === "frame" ? o.frame : o);
        if (!f) { this.status.dropped++; return; }
        if (this.lastT !== null && f.t - this.lastT > 0.5) this.status.gaps++;
        this.lastT = f.t;
        const now = performance.now();
        this.stamps.push(now);
        while (this.stamps.length && now - this.stamps[0] > 1000) this.stamps.shift();
        const sent = (o as { sentAt?: number }).sentAt;
        this.status = { ...this.status, received: this.status.received + 1, fps: this.stamps.length,
          latencyMs: typeof sent === "number" ? Math.max(0, Date.now() - sent) : f.meta?.latencyMs ?? null };
        onFrame(f);
        if (this.status.received % 5 === 0) onStatus(this.status);
      };
      ws.onerror = () => { this.status = { ...this.status, message: "connection error" }; };
      ws.onclose = () => {
        if (this.stopped) return;
        this.retry++;
        const wait = Math.min(10000, 500 * 2 ** Math.min(this.retry, 5));
        this.status = { ...this.status, state: "reconnecting", message: `connection lost, retrying in ${(wait / 1000).toFixed(1)} s` };
        onStatus(this.status);
        setTimeout(() => { if (!this.stopped) connect(); }, wait);
      };
    };
    connect();
  }

  stop() { this.stopped = true; this.ws?.close(); this.ws = null; }
}
