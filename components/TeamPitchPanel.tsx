"use client";
import { useState } from "react";
import type { TeamDetail } from "@/lib/types";
import { AttackArrow, Pitch } from "./Pitch";
import { HeatLayer, NetworkLayer, ShotLayer } from "./PitchLayers";

const TABS = [
  { key: "network", label: "Pass network" },
  { key: "touch", label: "Touches" },
  { key: "press", label: "Pressing" },
  { key: "defend", label: "Defensive actions" },
  { key: "shots", label: "Shot map" },
] as const;

export function TeamPitchPanel({ team }: { team: TeamDetail }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("network");
  const goals = team.shots.filter((s) => s[3] === 1).length;
  const xg = team.shots.reduce((a, s) => a + s[2], 0);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`rounded-lg px-3 py-1.5 text-xs transition ${tab === t.key ? "bg-accent font-semibold text-bg" : "border border-line text-muted hover:text-text"}`}>
            {t.label}
          </button>
        ))}
      </div>
      <Pitch>
        {tab === "network" && <NetworkLayer net={team.network} />}
        {tab === "touch" && <HeatLayer grid={team.heat.touch} />}
        {tab === "press" && <HeatLayer grid={team.heat.press} color="244,114,182" />}
        {tab === "defend" && <HeatLayer grid={team.heat.defend} color="34,211,238" />}
        {tab === "shots" && <ShotLayer shots={team.shots} />}
      </Pitch>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AttackArrow />
        <p className="mt-2 text-xs text-muted">
          {tab === "network" && "Season-average positions by role; line weight = completed passes between roles."}
          {tab === "touch" && "Where the team has the ball (passes, carries, receptions, shots)."}
          {tab === "press" && "Where the team applies pressure without the ball."}
          {tab === "defend" && "Tackles, interceptions, recoveries, blocks and clearances."}
          {tab === "shots" && `${team.shots.length} shots · ${goals} goals · ${xg.toFixed(1)} xG. Dot size = xG, filled = goal.`}
        </p>
      </div>
    </div>
  );
}
