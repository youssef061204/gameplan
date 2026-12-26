import type { RawFrame } from "../touchline/schema";

/** Interpolation is display-only. Model inputs always use the causal frozen GameFrame. */
export function replayFrame(frames: RawFrame[], time: number): RawFrame {
  const start = frames[0].t;
  const index = Math.max(
    0,
    Math.min(frames.length - 1, Math.floor((time - start) * 10 + 1e-5)),
  );
  const first = frames[index];
  const next = frames[index + 1];
  if (!next || next.period !== first.period) return first;
  const fraction = Math.max(
    0,
    Math.min(1, (time - first.t) / (next.t - first.t)),
  );
  if (fraction < 1e-5) return first;
  const positions = new Map(next.agents.map((a) => [a.id, a]));
  const lerp = (a: number, b: number) => a + (b - a) * fraction;
  return {
    ...first,
    t: time,
    agents: first.agents.map((a) => {
      const b = positions.get(a.id);
      return b ? { ...a, x: lerp(a.x, b.x), y: lerp(a.y, b.y) } : a;
    }),
    ball:
      first.ball && next.ball
        ? {
            ...first.ball,
            x: lerp(first.ball.x, next.ball.x),
            y: lerp(first.ball.y, next.ball.y),
          }
        : first.ball,
  };
}
