import "server-only";
import fs from "node:fs";
import path from "node:path";
import type { Summary, TeamDetail } from "./types";

const DATA = path.join(process.cwd(), "public", "data");

let cache: Summary | null = null;

export function getSummary(): Summary {
  if (!cache) cache = JSON.parse(fs.readFileSync(path.join(DATA, "summary.json"), "utf-8")) as Summary;
  return cache;
}

export function getTeam(id: number | string): TeamDetail | null {
  const p = path.join(DATA, "teams", `${id}.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf-8")) as TeamDetail;
}
