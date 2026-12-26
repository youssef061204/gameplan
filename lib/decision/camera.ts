export type DecisionCamera = {
  freeze: number;
  end: number;
  direction: number;
  centre: [number, number];
  height: number;
  distance: number;
  offset: number;
};

const ease = (value: number) => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

/** Frame the receiving options at the freeze, then track the recorded ball towards goal. */
export function decisionShot(
  camera: DecisionCamera,
  time: number,
  ball: {x: number; y: number} | null,
) {
  const settle = ease((time - camera.freeze + 3.5) / 3.5);
  const follow = ball ? ease((time - camera.freeze) / Math.max(.5, (camera.end - camera.freeze) * .65)) : 0;
  const [x, z] = camera.centre;
  const targetX = x + ((ball?.x ?? x) - x) * follow * .64;
  const targetZ = z + ((ball?.y ?? z) - z) * follow * .52;
  return {
    target: [targetX, .25, targetZ] as const,
    position: [
      targetX - camera.direction * (camera.offset + (1 - settle) * 9),
      camera.height + (1 - settle) * 8 + follow * 2,
      camera.distance + (1 - settle) * 8 + targetZ * .12,
    ] as const,
  };
}
