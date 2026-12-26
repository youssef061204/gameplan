import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import { decisionShot } from "../lib/decision/camera";
import { scenarios } from "../lib/decision/scenarios";
import type { DecisionData } from "../lib/decision/data";

describe("decision camera", () => {
  it.each(scenarios)("keeps the passer and receivers in frame for $title", (scenario) => {
    const data = JSON.parse(readFileSync("public/data/decisions/" + scenario.id + ".json", "utf8")) as DecisionData;
    const players = data.frame.agents.filter((a) => a.id === scenario.passer || scenario.receivers.some((id) => id === a.id));
    expect(players).toHaveLength(4);
    const centre: [number, number] = [
      players.reduce((sum, player) => sum + player.x, 0) / players.length,
      players.reduce((sum, player) => sum + player.y, 0) / players.length,
    ];
    const freeze = scenario.freeze / 10;
    const shot = decisionShot({ ...scenario.shot, freeze, end: scenario.end / 10, direction: data.direction, centre }, freeze, data.frame.ball);
    const camera = new PerspectiveCamera(38, 1.35, .1, 600);
    camera.position.set(...shot.position);
    camera.lookAt(...shot.target);
    camera.updateMatrixWorld();
    for (const player of players) {
      const { x, y } = new Vector3(player.x, 2.35, player.y).project(camera);
      expect(Math.abs(x)).toBeLessThan(.9);
      expect(Math.abs(y)).toBeLessThan(.9);
    }
  });
});
