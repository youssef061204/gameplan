import { readFileSync } from "node:fs";
import { scenarios } from "../lib/decision/scenarios";
import type { DecisionData } from "../lib/decision/data";
import { simulatePass } from "../lib/touchline/simulate";
import { passOptions } from "../lib/touchline/models";
const times: number[] = [];
for (const scenario of scenarios) {
  const data: DecisionData = JSON.parse(
    readFileSync("public/data/decisions/" + scenario.id + ".json", "utf8"),
  );
  const { frame, info, direction, model, xt } = data;
  const options = passOptions(frame, info, model, xt, direction);
  for (const target of scenario.receivers) {
    const start = performance.now();
    const sim = simulatePass(
      frame,
      info,
      xt,
      scenario.passer,
      target,
      direction,
      1000,
      scenario.freeze,
    );
    times.push(performance.now() - start);
    if (Object.values(sim.counts).reduce((a, b) => a + b, 0) !== 1000)
      throw Error("Invalid simulation counts");
    console.log(
      scenario.id,
      target,
      options.find((o) => o.to === target)?.p.toFixed(3),
      sim.completion.toFixed(3),
      times.at(-1)?.toFixed(2),
    );
  }
}
times.sort((a, b) => a - b);
console.log(
  "Simulation p95 (Node, ms):",
  times[Math.ceil(times.length * 0.95) - 1].toFixed(2),
);
