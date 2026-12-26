import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LiveEngine } from "../lib/touchline/engine";
import {
  decodeChunk,
  metricaInfo,
  type MetricaMeta,
} from "../lib/touchline/feeds";
import {
  passOptions,
  type PassModelJSON,
  type XT,
} from "../lib/touchline/models";
const dir = join(process.cwd(), "public/data/touchline");
const meta: MetricaMeta = JSON.parse(
  readFileSync(join(dir, "g2/meta.json"), "utf8"),
);
const info = metricaInfo(meta);
const model: PassModelJSON = JSON.parse(
  readFileSync(join(dir, "pass_model.json"), "utf8"),
);
const xt: XT = JSON.parse(readFileSync(join(dir, "xt.json"), "utf8"));
const events = meta.events
  .filter(
    (e) =>
      e.type === "PASS" &&
      e.from &&
      e.to &&
      (e.team === "home" || e.team === "away"),
  )
  .sort((a, b) => a.t - b.t);
const engine = new LiveEngine(info, "simulated-live");
const metrics = {
  eligible: 0,
  excluded: 0,
  valueTop1: 0,
  valueTop3: 0,
  distanceTop1: 0,
  distanceTop3: 0,
  completionTop1: 0,
  completionTop3: 0,
};
let idx = 0;
for (let k = 0; k < meta.chunks; k++) {
  const b = readFileSync(join(dir, "g2", `c${k}.bin`));
  for (const raw of decodeChunk(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
    meta,
    k,
  )) {
    engine.ingest(raw, 0);
    while (
      idx < events.length &&
      raw.t >= Math.floor((events[idx].t - 0.2) * 10) / 10
    ) {
      const e = events[idx++];
      const frame = engine.frameAt(engine.length - 1);
      if (frame.t > e.t || frame.possession.playerId !== e.from) {
        metrics.excluded++;
        continue;
      }
      const options = passOptions(
        frame,
        info,
        model,
        xt,
        engine.attackDir(e.team as "home" | "away", frame.period),
      ).filter((o) => !o.offside);
      if (!options.some((o) => o.to === e.to)) {
        metrics.excluded++;
        continue;
      }
      metrics.eligible++;
      const rank = (arr: typeof options) => arr.findIndex((o) => o.to === e.to);
      for (const [type, ordered] of [
        ["value", options],
        ["distance", [...options].sort((a, b) => a.dist - b.dist)],
        ["completion", [...options].sort((a, b) => b.p - a.p)],
      ] as const) {
        const r = rank(ordered);
        if (r === 0) metrics[`${type}Top1`]++;
        if (r < 3) metrics[`${type}Top3`]++;
      }
    }
  }
}
console.log(
  JSON.stringify(
    {
      match: meta.id,
      denominator: metrics.eligible,
      ...metrics,
      percentages: Object.fromEntries(
        Object.entries(metrics)
          .filter(([k]) => k.includes("Top"))
          .map(([k, v]) => [k, (100 * v) / metrics.eligible]),
      ),
    },
    null,
    2,
  ),
);
