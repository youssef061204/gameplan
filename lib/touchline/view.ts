import type { LiveEngine } from "./engine";
import type { Agent, GameFrame } from "./schema";

/** Frame at playhead time t, with positions interpolated between the two surrounding frames. */
export function frameAtTime(engine: LiveEngine, t: number): GameFrame | null {
  if (!engine.length) return null;
  const i = engine.indexAt(t);
  const f0 = engine.frameAt(i);
  if (i + 1 >= engine.length) return f0;
  const t1 = engine.timeAt(i + 1);
  if (t1 - f0.t > 1 || t1 <= f0.t) return f0;
  const a = Math.max(0, Math.min(1, (t - f0.t) / (t1 - f0.t)));
  if (a < 1e-3) return f0;
  const f1 = engine.frameAt(i + 1);
  const next = new Map(f1.agents.map((x) => [x.id, x]));
  const agents: Agent[] = f0.agents.map((p) => {
    const q = next.get(p.id);
    if (!q) return p;
    return { ...p, x: p.x + (q.x - p.x) * a, y: p.y + (q.y - p.y) * a, vx: p.vx + (q.vx - p.vx) * a, vy: p.vy + (q.vy - p.vy) * a };
  });
  const ball = f0.ball && f1.ball ? { ...f0.ball, x: f0.ball.x + (f1.ball.x - f0.ball.x) * a, y: f0.ball.y + (f1.ball.y - f0.ball.y) * a } : f0.ball;
  return { ...f0, t, agents, ball };
}

export const fmtClock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

export function label(engine: LiveEngine, id: string | null | undefined) {
  if (!id) return "—";
  const st = engine.stats.get(id);
  return st?.jersey != null ? `#${st.jersey}` : id;
}
