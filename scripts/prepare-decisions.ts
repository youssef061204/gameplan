import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scenarios } from "../lib/decision/scenarios";
import {
  decodeChunk,
  metricaInfo,
  type MetricaMeta,
} from "../lib/touchline/feeds";
import { LiveEngine } from "../lib/touchline/engine";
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
const out = join(process.cwd(), "public/data/decisions");
mkdirSync(out, { recursive: true });
for (const scenario of scenarios) {
  const frames = [];
  for (
    let k = Math.floor((scenario.freeze - 80) / 600);
    k <= Math.floor(scenario.end / 600);
    k++
  ) {
    const b = readFileSync(join(dir, "g2", `c${k}.bin`));
    frames.push(
      ...decodeChunk(
        b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
        meta,
        k,
      ).filter(
        (f) =>
          Math.round(f.t * 10) >= scenario.freeze - 80 &&
          Math.round(f.t * 10) <= scenario.end,
      ),
    );
  }
  const engine = new LiveEngine(info, "simulated-live");
  for (const f of frames)
    if (f.t * 10 <= scenario.freeze + 0.001) engine.ingest(f, 0);
  const frame = engine.frameAt(engine.length - 1);
  if (frame.possession.playerId !== scenario.passer)
    throw Error(scenario.id + ": unexpected ball carrier");
  const team = frame.possession.team!;
  const direction = engine.attackDir(team, frame.period);
  const options = passOptions(frame, info, model, xt, direction);
  if (
    !scenario.receivers.every((id) =>
      options.some((o) => o.to === id && !o.offside),
    )
  )
    throw Error(scenario.id + ": invalid receivers");
  writeFileSync(
    join(out, scenario.id + ".json"),
    JSON.stringify({ info, frames, frame, direction, model, xt }),
  );
  console.log(
    scenario.id,
    frame.t,
    options
      .filter((o) => scenario.receivers.some((id) => id === o.to))
      .map((o) => [o.to, o.p.toFixed(3)]),
  );
}
