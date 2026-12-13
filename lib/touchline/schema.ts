/**
 * touchline.gamestate/v1: the contract between every live source and the analytics engine.
 *
 * Coordinates are metres with the origin on the centre spot. x runs along the pitch length
 * (left goal at -length/2), y across it. A source may send raw observations (positions only);
 * the engine derives velocity, acceleration, possession and everything else causally, from
 * frames it has already received. Nothing downstream may read a frame before it arrives.
 */
export const SCHEMA = "touchline.gamestate/v1";

export type TeamSide = "home" | "away" | "referee" | "unknown";

/** How a frame was produced. Shown to the user on every view. */
export type Provenance =
  | "simulated-live" //   prerecorded provider tracking replayed frame by frame on a wall clock
  | "live-cv" //          GamePlan computer vision running on a live video source in this browser
  | "live-feed"; //       an external process (e.g. the GamePlan GPU server) streaming frames over WebSocket

export type RawAgent = {
  id: string; //          stable tracking id ("P7", "T12"); never a guessed identity
  team: TeamSide;
  x: number;
  y: number;
  jersey?: number | null; // only when actually known
  conf?: number; //        detection / association confidence 0..1 (1 for provider tracking)
  measured?: boolean; //   false when the position is a filter prediction through an occlusion
};

export type RawFrame = {
  schema?: string;
  t: number; //           match clock in seconds
  period: number;
  agents: RawAgent[];
  ball: { x: number; y: number; measured: boolean; conf?: number } | null;
  /** optional diagnostics from the producer */
  meta?: { fps?: number; latencyMs?: number; calibrated?: boolean; reprojErrPx?: number; detector?: string };
};

export type Agent = RawAgent & {
  vx: number; vy: number; ax: number; ay: number; speed: number;
  heading: number; //     radians, estimated from velocity (not body pose)
};

export type GameFrame = {
  i: number; //           engine index (receive order)
  t: number;
  period: number;
  agents: Agent[];
  ball: { x: number; y: number; vx: number; vy: number; measured: boolean; conf: number } | null;
  possession: { team: "home" | "away" | null; playerId: string | null; prob: { home: number; away: number } };
  provenance: Provenance;
  receivedAt: number; //  performance.now() when ingested
  meta?: RawFrame["meta"];
};

export type MatchInfo = {
  id: string;
  title: string;
  source: string;
  pitch: { length: number; width: number };
  teams: { home: { name: string; color: string }; away: { name: string; color: string } };
  /** attacking direction per team per period (+1 = towards +x). Live sources infer it. */
  attack: { home: Record<string, number>; away: Record<string, number> };
  goalkeepers?: { home?: string; away?: string };
  hz: number;
};

export type DetectedEvent = {
  id: number;
  t: number;
  kind: "pass" | "pass-failed" | "possession-change" | "shot" | "interception" | "tackle" | "press" | "counter" | "progressive-run";
  team: "home" | "away";
  from?: string | null;
  to?: string | null;
  x: number; y: number;
  ex?: number; ey?: number;
  conf: number;
  note?: string;
};

/** Validate an incoming frame from an untrusted source (WebSocket, file). Returns null if unusable. */
export function parseRawFrame(v: unknown): RawFrame | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.t !== "number" || !Array.isArray(o.agents)) return null;
  const agents: RawAgent[] = [];
  for (const a of o.agents as unknown[]) {
    if (!a || typeof a !== "object") continue;
    const r = a as Record<string, unknown>;
    if (typeof r.x !== "number" || typeof r.y !== "number" || !Number.isFinite(r.x) || !Number.isFinite(r.y)) continue;
    const team = r.team === "home" || r.team === "away" || r.team === "referee" ? r.team : "unknown";
    agents.push({
      id: String(r.id ?? `T${agents.length}`).slice(0, 24), team, x: r.x, y: r.y,
      jersey: typeof r.jersey === "number" ? r.jersey : null,
      conf: typeof r.conf === "number" ? Math.max(0, Math.min(1, r.conf)) : 1,
      measured: r.measured !== false,
    });
  }
  let ball: RawFrame["ball"] = null;
  const b = o.ball as Record<string, unknown> | null | undefined;
  if (b && typeof b.x === "number" && typeof b.y === "number" && Number.isFinite(b.x) && Number.isFinite(b.y)) {
    ball = { x: b.x, y: b.y, measured: b.measured !== false, conf: typeof b.conf === "number" ? b.conf : 1 };
  }
  return {
    t: o.t, period: typeof o.period === "number" ? o.period : 1, agents, ball,
    meta: typeof o.meta === "object" && o.meta ? (o.meta as RawFrame["meta"]) : undefined,
  };
}
