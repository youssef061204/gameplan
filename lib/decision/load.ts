import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DecisionScenario } from "./scenarios";
import type { DecisionData } from "./data";
export function loadDecision(scenario: DecisionScenario): DecisionData {
  const data: DecisionData = JSON.parse(
    readFileSync(
      join(process.cwd(), "public", "data", "decisions", scenario.id + ".json"),
      "utf8",
    ),
  );
  return {
    ...data,
    frames: data.frames.filter((f) => Math.round(f.t * 10) === scenario.freeze),
  };
}
