import { readFileSync, writeFileSync } from "node:fs";
import { scenarios } from "../lib/decision/scenarios";
import type { DecisionData } from "../lib/decision/data";
for (const scenario of scenarios) {
  const data: DecisionData = JSON.parse(
    readFileSync("public/data/decisions/" + scenario.id + ".json", "utf8"),
  );
  const f = data.frame,
    x = (v: number) => 540 + v * data.direction * 9.6,
    y = (v: number) => 350 + v * data.direction * 9.6;
  const holder = f.agents.find((a) => a.id === scenario.passer)!;
  const lines = scenario.receivers
    .map((id) => {
      const a = f.agents.find((p) => p.id === id)!;
      return `<line x1="${x(holder.x)}" y1="${y(holder.y)}" x2="${x(a.x)}" y2="${y(a.y)}" stroke="#d3fa52" stroke-width="2" stroke-dasharray="6 6" opacity=".45"/>`;
    })
    .join("");
  const players = [...f.agents]
    .sort(
      (a, b) =>
        Number(scenario.receivers.some((id) => id === a.id)) -
        Number(scenario.receivers.some((id) => id === b.id)),
    )
    .map((a) => {
      const c = scenario.receivers.some((id) => id === a.id);
      return `<g transform="translate(${x(a.x)} ${y(a.y)})">${c ? '<circle r="23" stroke="#d3fa52" stroke-width="2" fill="#d3fa52" fill-opacity=".14"/>' : ""}<circle r="${c ? 14 : 11}" fill="${a.team === "home" ? "#ed694e" : "#5688e9"}" stroke="${a.id === scenario.passer ? "#fff" : "#132b23"}" stroke-width="2"/><text fill="#fff" font-family="Arial,sans-serif" font-size="${c ? 12 : 10}" font-weight="800" text-anchor="middle" dy="4">${a.jersey ?? a.id.slice(1)}</text></g>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 700"><defs><linearGradient id="grass" x2="1" y2="1"><stop stop-color="#245b41"/><stop offset="1" stop-color="#103b2b"/></linearGradient><pattern id="mow" width="160" height="700" patternUnits="userSpaceOnUse"><rect width="80" height="700" fill="#fff" opacity=".035"/></pattern></defs><rect width="1080" height="700" fill="url(#grass)"/><rect width="1080" height="700" fill="url(#mow)"/><g fill="none" stroke="#e9f1d9" stroke-opacity=".56" stroke-width="2"><rect x="36" y="24" width="1008" height="652"/><path d="M540 24V676"/><circle cx="540" cy="350" r="88"/><rect x="36" y="156" width="158.4" height="388"/><rect x="885.6" y="156" width="158.4" height="388"/><rect x="36" y="262" width="53" height="176"/><rect x="991" y="262" width="53" height="176"/><rect x="16" y="315" width="20" height="70"/><rect x="1044" y="315" width="20" height="70"/><path d="M194 280A88 88 0 0 1 194 420M886 280A88 88 0 0 0 886 420"/></g>${lines}${players}${f.ball ? `<circle cx="${x(f.ball.x)}" cy="${y(f.ball.y)}" r="5" fill="#fff" stroke="#17251d"/>` : ""}</svg>`;
  writeFileSync("public/data/decisions/" + scenario.id + ".svg", svg);
}
