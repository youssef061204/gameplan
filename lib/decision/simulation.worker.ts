import { simulatePass } from "../touchline/simulate";
import type { DecisionData } from "./data";
self.onmessage = (
  event: MessageEvent<{
    data: DecisionData;
    target: string;
    shift: number;
    moves: Record<string, { x: number; y: number }>;
    seed: number;
  }>,
) => {
  const { data, target, shift, moves, seed } = event.data;
  const { frame, info, xt, direction } = data;
  const defender = frame.possession.team === "home" ? "away" : "home";
  const agents = frame.agents.map((a) => {
    const shifted =
      a.team === defender && a.id !== info.goalkeepers?.[defender]
        ? {
            ...a,
            x: Math.max(
              -info.pitch.length / 2,
              Math.min(info.pitch.length / 2, a.x - shift * direction),
            ),
          }
        : a;
    return moves[a.id] ? { ...shifted, ...moves[a.id], vx: 0, vy: 0 } : shifted;
  });
  const started = performance.now();
  const result = simulatePass(
    frame,
    info,
    xt,
    frame.possession.playerId!,
    target,
    direction,
    1000,
    seed,
    agents,
  );
  self.postMessage({ ...result, elapsedMs: performance.now() - started });
};
