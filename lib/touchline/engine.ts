/**
 * LiveEngine: causal game-state reconstruction and incremental analytics.
 *
 * Frames are ingested strictly in arrival order. Every derived quantity at frame i uses only
 * frames 0..i (velocity, possession, events, stats, formations), so the same code is valid on
 * a true live source and on simulated-live playback. History is kept in compact typed arrays
 * so a full 90-minute match (~55k frames at 10 Hz) can be rewound and replayed.
 */
import type { Agent, DetectedEvent, GameFrame, MatchInfo, Provenance, RawFrame, TeamSide } from "./schema";
import { formationFromDepths, hullArea } from "../vision";

const SPRINT = 7.0; //   m/s (25.2 km/h)
const HSR = 5.5; //      m/s (19.8 km/h) high-speed running
const CONTROL_R = 1.6; // m, ball considered under a player's control
const MAX_SPEED = 12.5; // m/s, faster displacements are treated as tracking jumps
const SPEED_BINS = [2, 4, 5.5, 7];
export const HEAT_W = 21, HEAT_H = 14;

type Slot = { id: string; team: TeamSide; jersey: number | null };
type Kin = { x: number; y: number; vx: number; vy: number; ax: number; ay: number; t: number };

export type PlayerStats = {
  id: string; team: TeamSide; jersey: number | null;
  seconds: number; distance: number; hsr: number; sprint: number; sprints: number; topSpeed: number;
  speedHist: number[]; heat: number[];
  touches: number; passes: number; passesDone: number; received: number; pressures: number; progressiveCarries: number;
  sumX: number; sumY: number; n: number;
};

export type TeamShape = {
  team: "home" | "away"; n: number; cx: number; cy: number; width: number; depth: number; area: number;
  lineHeight: number | null; //  distance of the last defensive line from own goal (m)
  highLine: number | null; //    most advanced outfield player from own goal (m)
  spacing: number; //            mean nearest-teammate distance (m)
};

export type TimelinePoint = { t: number; i: number; poss: "home" | "away" | null; pHome: number; homeLine: number | null; awayLine: number | null; homeArea: number; awayArea: number; ballX: number | null };

export class LiveEngine {
  info: MatchInfo;
  provenance: Provenance;
  slots: Slot[] = [];
  private slotOf = new Map<string, number>();
  // history (compact)
  private T: number[] = [];
  private P: number[] = [];
  private RX: number[] = []; //   receivedAt
  private A: Float32Array[] = []; // per frame: [slot, x, y, vx, vy, ax, ay, conf, measured] * k
  private B: (Float32Array | null)[] = []; // ball [x, y, vx, vy, measured, conf]
  private POSS: { team: "home" | "away" | null; pid: number; ph: number }[] = [];
  private META: (RawFrame["meta"] | undefined)[] = [];
  private last = new Map<number, Kin>();
  private lastBall: Kin | null = null;
  // incremental analytics
  stats = new Map<string, PlayerStats>();
  events: DetectedEvent[] = [];
  timeline: TimelinePoint[] = [];
  formations: { t: number; home: string | null; away: string | null }[] = [];
  passLinks = new Map<string, number>(); // "from>to" counts (detected completed passes)
  private holder: { slot: number; team: "home" | "away"; since: number; lastT: number; lastX: number; lastY: number; startX: number; startY: number } | null = null;
  private pendingRelease: { slot: number; team: "home" | "away"; t: number; x: number; y: number } | null = null;
  private candidate: { slot: number; n: number } | null = null;
  private lastShotT = -99;
  private lastPressT = -99;
  private pressStart: number | null = null;
  private possWon: { team: "home" | "away"; t: number; x: number } | null = null;
  private lastCounterT = -99;
  private posWindow: { t: number; pos: Map<string, number> }[] = [];
  private eid = 1;
  private attackSeen: Record<string, { home: number; away: number; n: number }> = {};
  version = 0;

  constructor(info: MatchInfo, provenance: Provenance) {
    this.info = info;
    this.provenance = provenance;
  }

  get length() { return this.T.length; }
  get liveT() { return this.T.length ? this.T[this.T.length - 1] : 0; }
  timeAt(i: number) { return this.T[i]; }

  /** +1 if `team` attacks towards +x in `period`. Uses provider metadata or infers it causally. */
  attackDir(team: "home" | "away", period: number): number {
    const v = this.info.attack[team]?.[String(period)];
    if (v) return v;
    const s = this.attackSeen[String(period)];
    if (!s || s.n === 0) return team === "home" ? 1 : -1;
    // the side whose average x is lower defends the left goal, so it attacks +x
    const homeLeft = s.home / s.n < s.away / s.n;
    return (team === "home") === homeLeft ? 1 : -1;
  }

  private slot(a: { id: string; team: TeamSide; jersey?: number | null }) {
    let s = this.slotOf.get(a.id);
    if (s === undefined) {
      s = this.slots.length;
      this.slots.push({ id: a.id, team: a.team, jersey: a.jersey ?? null });
      this.slotOf.set(a.id, s);
    } else if (a.team !== "unknown") {
      this.slots[s].team = a.team;
    }
    return s;
  }

  ingest(raw: RawFrame, receivedAt = typeof performance !== "undefined" ? performance.now() : Date.now()) {
    const i = this.T.length;
    if (i > 0 && raw.t <= this.T[i - 1] - 1e-6 && raw.period === this.P[i - 1]) return; // out-of-order frame: drop
    const t = raw.t;
    const k = raw.agents.length;
    const arr = new Float32Array(k * 9);
    const seen = new Set<number>();
    raw.agents.forEach((a, j) => {
      const s = this.slot(a);
      seen.add(s);
      const prev = this.last.get(s);
      let vx = 0, vy = 0, ax = 0, ay = 0;
      if (prev && t > prev.t && t - prev.t < 1.5) {
        const dt = t - prev.t;
        let ivx = (a.x - prev.x) / dt, ivy = (a.y - prev.y) / dt;
        const sp = Math.hypot(ivx, ivy);
        if (sp > MAX_SPEED) { ivx *= MAX_SPEED / sp; ivy *= MAX_SPEED / sp; }
        const al = Math.min(1, dt / 0.25); // ~0.25 s smoothing time constant
        vx = prev.vx + al * (ivx - prev.vx);
        vy = prev.vy + al * (ivy - prev.vy);
        ax = prev.ax + al * ((vx - prev.vx) / dt - prev.ax);
        ay = prev.ay + al * ((vy - prev.vy) / dt - prev.ay);
        this.accumulate(a, s, prev, dt, Math.hypot(vx, vy));
      } else {
        this.accumulate(a, s, null, 0, 0);
      }
      this.last.set(s, { x: a.x, y: a.y, vx, vy, ax, ay, t });
      arr.set([s, a.x, a.y, vx, vy, ax, ay, a.conf ?? 1, a.measured === false ? 0 : 1], j * 9);
    });
    for (const s of [...this.last.keys()]) if (!seen.has(s) && t - this.last.get(s)!.t > 2) this.last.delete(s);

    let ballArr: Float32Array | null = null;
    if (raw.ball) {
      const pb = this.lastBall;
      let vx = 0, vy = 0;
      if (pb && t > pb.t && t - pb.t < 1) {
        const dt = t - pb.t;
        const al = Math.min(1, dt / 0.12);
        vx = pb.vx + al * ((raw.ball.x - pb.x) / dt - pb.vx);
        vy = pb.vy + al * ((raw.ball.y - pb.y) / dt - pb.vy);
      }
      this.lastBall = { x: raw.ball.x, y: raw.ball.y, vx, vy, ax: 0, ay: 0, t };
      ballArr = new Float32Array([raw.ball.x, raw.ball.y, vx, vy, raw.ball.measured ? 1 : 0, raw.ball.conf ?? 1]);
    }

    this.T.push(t); this.P.push(raw.period); this.RX.push(receivedAt); this.A.push(arr); this.B.push(ballArr); this.META.push(raw.meta);
    // attack-direction inference (only used when the source has no metadata)
    const key = String(raw.period);
    const sAtt = (this.attackSeen[key] ??= { home: 0, away: 0, n: 0 });
    let hx = 0, hn = 0, axx = 0, an = 0;
    for (const a of raw.agents) { if (a.team === "home") { hx += a.x; hn++; } else if (a.team === "away") { axx += a.x; an++; } }
    if (hn && an && sAtt.n < 600) { sAtt.home += hx / hn; sAtt.away += axx / an; sAtt.n++; }

    const poss = this.possession(i);
    this.POSS.push(poss);
    this.detect(i, poss);
    if (this.timeline.length === 0 || t - this.timeline[this.timeline.length - 1].t >= 1) this.sampleTimeline(i);
    this.version++;
  }

  private accumulate(a: { id: string; team: TeamSide; x: number; y: number; jersey?: number | null }, s: number, prev: Kin | null, dt: number, speed: number) {
    let st = this.stats.get(a.id);
    if (!st) {
      st = { id: a.id, team: a.team, jersey: a.jersey ?? null, seconds: 0, distance: 0, hsr: 0, sprint: 0, sprints: 0, topSpeed: 0, speedHist: [0, 0, 0, 0, 0], heat: new Array(HEAT_W * HEAT_H).fill(0), touches: 0, passes: 0, passesDone: 0, received: 0, pressures: 0, progressiveCarries: 0, sumX: 0, sumY: 0, n: 0 };
      this.stats.set(a.id, st);
    }
    if (a.team !== "unknown") st.team = a.team;
    const L = this.info.pitch.length, W = this.info.pitch.width;
    const hx = Math.min(HEAT_W - 1, Math.max(0, Math.floor(((a.x + L / 2) / L) * HEAT_W)));
    const hy = Math.min(HEAT_H - 1, Math.max(0, Math.floor(((a.y + W / 2) / W) * HEAT_H)));
    st.heat[hy * HEAT_W + hx]++;
    st.sumX += a.x; st.sumY += a.y; st.n++;
    if (!prev) return;
    const d = Math.hypot(a.x - prev.x, a.y - prev.y);
    if (d / dt > MAX_SPEED) return; // tracking jump, not running
    st.seconds += dt;
    st.distance += d;
    if (speed > HSR) st.hsr += d;
    const prevSpeed = Math.hypot(prev.vx, prev.vy);
    if (speed > SPRINT) { st.sprint += d; if (prevSpeed <= SPRINT) st.sprints++; }
    if (speed > st.topSpeed && speed < 11) st.topSpeed = speed;
    let b = 0;
    while (b < SPEED_BINS.length && speed > SPEED_BINS[b]) b++;
    st.speedHist[b] += dt;
  }

  /** Ball-holder estimate: nearest player within control radius, plus a soft team split. */
  private possession(i: number) {
    const ball = this.B[i];
    const arr = this.A[i];
    if (!ball) return { team: this.POSS[i - 1]?.team ?? null, pid: -1, ph: this.POSS[i - 1]?.ph ?? 0.5 };
    let best = -1, bd = 1e9, wh = 0, wa = 0;
    for (let j = 0; j < arr.length; j += 9) {
      const s = arr[j], team = this.slots[s].team;
      if (team !== "home" && team !== "away") continue;
      const d = Math.hypot(arr[j + 1] - ball[0], arr[j + 2] - ball[1]);
      const w = Math.exp(-d / 2);
      if (team === "home") wh += w; else wa += w;
      if (d < bd) { bd = d; best = s; }
    }
    const ph = wh + wa > 1e-9 ? wh / (wh + wa) : this.POSS[i - 1]?.ph ?? 0.5;
    const prev = this.POSS[i - 1];
    if (best >= 0 && bd < CONTROL_R) return { team: this.slots[best].team as "home" | "away", pid: best, ph };
    return { team: prev?.team ?? null, pid: -1, ph };
  }

  /** Incremental event detection from the possession sequence and ball kinematics. */
  private detect(i: number, poss: { team: "home" | "away" | null; pid: number; ph: number }) {
    const t = this.T[i];
    const ball = this.B[i];
    if (!ball) return;
    const bx = ball[0], by = ball[1], bsp = Math.hypot(ball[2], ball[3]);
    const period = this.P[i];

    // confirm a new holder after 2 consecutive frames to suppress fly-by contacts
    if (poss.pid >= 0) {
      if (this.candidate && this.candidate.slot === poss.pid) this.candidate.n++;
      else this.candidate = { slot: poss.pid, n: 1 };
    } else this.candidate = null;

    const h = this.holder;
    if (h && poss.pid === h.slot) { h.lastT = t; h.lastX = bx; h.lastY = by; }
    if (h && poss.pid !== h.slot && t - h.lastT > 0 && !this.pendingRelease) {
      this.pendingRelease = { slot: h.slot, team: h.team, t: h.lastT, x: h.lastX, y: h.lastY };
    }

    if (this.candidate && this.candidate.n >= 2 && (!h || this.candidate.slot !== h.slot)) {
      const s = this.candidate.slot;
      const team = this.slots[s].team as "home" | "away";
      const rel = this.pendingRelease ?? (h ? { slot: h.slot, team: h.team, t: h.lastT, x: h.lastX, y: h.lastY } : null);
      if (rel) {
        const travel = Math.hypot(bx - rel.x, by - rel.y);
        const fromId = this.slots[rel.slot].id, toId = this.slots[s].id;
        if (rel.team === team && travel > 3) {
          this.push({ t: rel.t, kind: "pass", team, from: fromId, to: toId, x: rel.x, y: rel.y, ex: bx, ey: by, conf: 0.8 });
          this.bump(fromId, "passes"); this.bump(fromId, "passesDone"); this.bump(toId, "received");
          const k = `${fromId}>${toId}`;
          this.passLinks.set(k, (this.passLinks.get(k) ?? 0) + 1);
        } else if (rel.team !== team) {
          if (travel > 6) {
            this.push({ t: rel.t, kind: "pass-failed", team: rel.team, from: fromId, to: null, x: rel.x, y: rel.y, ex: bx, ey: by, conf: 0.7 });
            this.bump(fromId, "passes");
            this.push({ t, kind: "interception", team, from: toId, x: bx, y: by, conf: 0.65 });
          } else {
            this.push({ t, kind: "tackle", team, from: toId, to: fromId, x: bx, y: by, conf: 0.55, note: "duel won / ball recovered" });
          }
          this.push({ t, kind: "possession-change", team, from: toId, x: bx, y: by, conf: 0.75 });
          this.possWon = { team, t, x: bx * this.attackDir(team, period) };
        }
        // progressive carry by the previous holder
        if (h && h.slot === rel.slot) {
          const dir = this.attackDir(h.team, period);
          const gain = (rel.x - h.startX) * dir;
          if (gain > 10 && rel.t - h.since < 12) {
            this.push({ t: rel.t, kind: "progressive-run", team: h.team, from: this.slots[h.slot].id, x: h.startX, y: h.startY, ex: rel.x, ey: rel.y, conf: 0.6, note: `carried ${gain.toFixed(0)} m upfield` });
            this.bump(this.slots[h.slot].id, "progressiveCarries");
          }
        }
      }
      this.bump(this.slots[s].id, "touches");
      this.holder = { slot: s, team, since: t, lastT: t, lastX: bx, lastY: by, startX: bx, startY: by };
      this.pendingRelease = null;
    }

    // shots: fast ball heading at the goal mouth from within 35 m
    if (bsp > 13 && t - this.lastShotT > 3) {
      for (const goalX of [-this.info.pitch.length / 2, this.info.pitch.length / 2]) {
        const vx = ball[2], vy = ball[3];
        if (Math.sign(goalX - bx) !== Math.sign(vx) || Math.abs(goalX - bx) > 35) continue;
        const tt = (goalX - bx) / vx;
        const yAt = by + vy * tt;
        if (tt > 0 && tt < 2.5 && Math.abs(yAt) < 3.66 + 2.5) {
          const attTeam = (["home", "away"] as const).find((tm) => this.attackDir(tm, period) === Math.sign(goalX)) ?? "home";
          const shooter = this.holder && this.holder.team === attTeam ? this.slots[this.holder.slot].id : (this.pendingRelease && this.pendingRelease.team === attTeam ? this.slots[this.pendingRelease.slot].id : null);
          this.push({ t, kind: "shot", team: attTeam, from: shooter, x: bx, y: by, ex: goalX, ey: yAt, conf: 0.6, note: `ball ${bsp.toFixed(0)} m/s towards goal` });
          this.lastShotT = t;
        }
      }
    }

    // pressing: >=2 defenders within 5 m of the ball holder for 1.5 s
    if (this.holder && poss.pid === this.holder.slot) {
      const arr = this.A[i];
      let n = 0;
      const pressers: string[] = [];
      for (let j = 0; j < arr.length; j += 9) {
        const sl = this.slots[arr[j]];
        if (sl.team === this.holder.team || (sl.team !== "home" && sl.team !== "away")) continue;
        if (Math.hypot(arr[j + 1] - bx, arr[j + 2] - by) < 5) { n++; pressers.push(sl.id); }
      }
      if (n >= 2) {
        if (this.pressStart === null) this.pressStart = t;
        if (t - this.pressStart >= 1.5 && t - this.lastPressT > 6) {
          const team = this.holder.team === "home" ? "away" : "home";
          this.push({ t: this.pressStart, kind: "press", team, from: pressers[0], to: this.slots[this.holder.slot].id, x: bx, y: by, conf: 0.7, note: `${n} players pressing within 5 m` });
          pressers.forEach((p) => this.bump(p, "pressures"));
          this.lastPressT = t;
        }
      } else this.pressStart = null;
    }

    // counter-attack: possession won in own half, ball >30 m further upfield within 10 s
    if (this.possWon && t - this.possWon.t < 10 && t - this.lastCounterT > 15 && this.holder?.team === this.possWon.team) {
      const ax = bx * this.attackDir(this.possWon.team, period);
      if (this.possWon.x < 0 && ax - this.possWon.x > 30) {
        this.push({ t: this.possWon.t, kind: "counter", team: this.possWon.team, x: bx, y: by, conf: 0.6, note: `ball moved ${(ax - this.possWon.x).toFixed(0)} m upfield in ${(t - this.possWon.t).toFixed(1)} s after the turnover` });
        this.lastCounterT = t;
        this.possWon = null;
      }
    }
  }

  private bump(id: string, k: "passes" | "passesDone" | "received" | "touches" | "pressures" | "progressiveCarries") {
    const st = this.stats.get(id);
    if (st) st[k]++;
  }

  private push(e: Omit<DetectedEvent, "id">) {
    this.events.push({ ...e, id: this.eid++ });
  }

  private sampleTimeline(i: number) {
    const f = this.frameAt(i);
    const sh = this.shapes(f);
    this.timeline.push({ t: f.t, i, poss: f.possession.team, pHome: f.possession.prob.home, homeLine: sh.home?.lineHeight ?? null, awayLine: sh.away?.lineHeight ?? null, homeArea: sh.home?.area ?? 0, awayArea: sh.away?.area ?? 0, ballX: f.ball?.x ?? null });
    // formation every 5 s from 30 s of average positions in each team's attacking frame
    const pos = new Map<string, number>();
    for (const a of f.agents) if (a.team === "home" || a.team === "away") pos.set(a.id, a.x);
    this.posWindow.push({ t: f.t, pos });
    while (this.posWindow.length && f.t - this.posWindow[0].t > 30) this.posWindow.shift();
    if (this.timeline.length % 5 === 0) {
      const fm = { t: f.t, home: this.formationOf("home", f), away: this.formationOf("away", f) };
      this.formations.push(fm);
    }
  }

  private formationOf(team: "home" | "away", f: GameFrame) {
    const ids = f.agents.filter((a) => a.team === team && a.id !== this.info.goalkeepers?.[team]);
    if (ids.length < 9) return null;
    const dir = this.attackDir(team, f.period);
    // use per-player mean position over the window (from stats running sums would be whole-match; use window instead)
    // each player's mean x over the last 30 s, in the team's attacking frame
    const depths = ids.map((a) => {
      let sx = 0, n = 0;
      for (const w of this.posWindow) { const x = w.pos.get(a.id); if (x !== undefined) { sx += x; n++; } }
      return (n ? sx / n : a.x) * dir;
    });
    // drop the deepest player if no keeper id is known (it is almost always the keeper)
    let d = depths.sort((x, y) => x - y);
    if (!this.info.goalkeepers?.[team] && d.length > 10) d = d.slice(1);
    return formationFromDepths(d.slice(0, 10));
  }

  /** Materialise frame i (i < length). Causal by construction: stores only what was ingested. */
  frameAt(i: number): GameFrame {
    i = Math.max(0, Math.min(this.T.length - 1, i));
    const arr = this.A[i];
    const agents: Agent[] = [];
    for (let j = 0; j < arr.length; j += 9) {
      const sl = this.slots[arr[j]];
      const vx = arr[j + 3], vy = arr[j + 4];
      agents.push({ id: sl.id, team: sl.team, jersey: sl.jersey, x: arr[j + 1], y: arr[j + 2], vx, vy, ax: arr[j + 5], ay: arr[j + 6], conf: arr[j + 7], measured: arr[j + 8] > 0, speed: Math.hypot(vx, vy), heading: Math.atan2(vy, vx) });
    }
    const b = this.B[i];
    const p = this.POSS[i];
    return {
      i, t: this.T[i], period: this.P[i], agents,
      ball: b ? { x: b[0], y: b[1], vx: b[2], vy: b[3], measured: b[4] > 0, conf: b[5] } : null,
      possession: { team: p.team, playerId: p.pid >= 0 ? this.slots[p.pid].id : null, prob: { home: p.ph, away: 1 - p.ph } },
      provenance: this.provenance, receivedAt: this.RX[i], meta: this.META[i],
    };
  }

  /** Index of the last frame with t <= time (binary search on the receive-ordered clock). */
  indexAt(time: number) {
    let lo = 0, hi = this.T.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.T[m] <= time) lo = m; else hi = m - 1; }
    return lo;
  }

  /** Short history of positions for one agent ending at frame i (for trails / forecasting). */
  history(id: string, i: number, seconds: number, every = 1): [number, number][] {
    const s = this.slotOf.get(id);
    if (s === undefined) return [];
    const out: [number, number][] = [];
    const t0 = this.T[i] - seconds;
    for (let k = i; k >= 0 && this.T[k] >= t0; k -= every) {
      const arr = this.A[k];
      for (let j = 0; j < arr.length; j += 9) if (arr[j] === s) { out.push([arr[j + 1], arr[j + 2]]); break; }
    }
    return out.reverse();
  }

  ballHistory(i: number, seconds: number): [number, number][] {
    const out: [number, number][] = [];
    const t0 = this.T[i] - seconds;
    for (let k = i; k >= 0 && this.T[k] >= t0; k--) { const b = this.B[k]; if (b) out.push([b[0], b[1]]); }
    return out.reverse();
  }

  /** Position of every agent at the frame nearest to `time` (used for model history sampling). */
  positionsNear(time: number): Map<string, [number, number]> & { ball?: [number, number] | null } {
    const i = this.indexAt(time);
    const m = new Map<string, [number, number]>() as Map<string, [number, number]> & { ball?: [number, number] | null };
    if (i < 0) return m;
    const arr = this.A[i];
    for (let j = 0; j < arr.length; j += 9) m.set(this.slots[arr[j]].id, [arr[j + 1], arr[j + 2]]);
    const b = this.B[i];
    m.ball = b ? [b[0], b[1]] : null;
    return m;
  }

  shapes(f: GameFrame): { home: TeamShape | null; away: TeamShape | null } {
    const one = (team: "home" | "away"): TeamShape | null => {
      const ag = f.agents.filter((a) => a.team === team);
      if (ag.length < 5) return null;
      const dir = this.attackDir(team, f.period);
      const L2 = this.info.pitch.length / 2;
      const gk = this.info.goalkeepers?.[team];
      const out = ag.filter((a) => a.id !== gk);
      const depth = out.map((a) => a.x * dir).sort((a, b) => a - b); // own goal at -L2
      const pts = out.map((a) => [a.x, a.y] as [number, number]);
      const xs = out.map((a) => a.x), ys = out.map((a) => a.y).sort((a, b) => a - b);
      const q = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))))];
      const dsorted = [...depth];
      // without a known keeper, the deepest player is treated as the keeper
      const line = gk ? dsorted[0] : dsorted[1];
      let sp = 0;
      for (const a of out) {
        let m = 1e9;
        for (const b of out) if (a !== b) m = Math.min(m, Math.hypot(a.x - b.x, a.y - b.y));
        sp += m;
      }
      return {
        team, n: ag.length,
        cx: xs.reduce((s, v) => s + v, 0) / xs.length, cy: ys.reduce((s, v) => s + v, 0) / ys.length,
        width: q(ys, 0.95) - q(ys, 0.05), depth: q(dsorted, 0.95) - q(dsorted, gk ? 0 : 0.1),
        area: hullArea(pts), lineHeight: line !== undefined ? line + L2 : null, highLine: dsorted.length ? dsorted[dsorted.length - 1] + L2 : null,
        spacing: out.length > 1 ? sp / out.length : 0,
      };
    };
    return { home: one("home"), away: one("away") };
  }

  /** Numerical balance in a 3x3 grid (thirds x channels), from the attacking team's view of x. */
  overloads(f: GameFrame) {
    const L = this.info.pitch.length, W = this.info.pitch.width;
    const g = Array.from({ length: 9 }, () => ({ home: 0, away: 0 }));
    for (const a of f.agents) {
      if (a.team !== "home" && a.team !== "away") continue;
      const cx = Math.min(2, Math.max(0, Math.floor(((a.x + L / 2) / L) * 3)));
      const cy = Math.min(2, Math.max(0, Math.floor(((a.y + W / 2) / W) * 3)));
      g[cy * 3 + cx][a.team]++;
    }
    return g;
  }

  latestFormation() { return this.formations[this.formations.length - 1] ?? null; }

  eventsUntil(t: number) {
    // events are pushed in detection order; their `t` may precede detection slightly (pass start)
    return this.events.filter((e) => e.t <= t);
  }
}
