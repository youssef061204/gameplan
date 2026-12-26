"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import type { Studio as StudioComponent } from "./Studio";
import type { DecisionData } from "@/lib/decision/data";
import { scenarios, type DecisionScenario } from "@/lib/decision/scenarios";
export function Decision({
  scenario,
  data,
}: {
  scenario: DecisionScenario;
  data: DecisionData;
}) {
  return <Launcher key={scenario.id} scenario={scenario} data={data} />;
}
function Launcher({
  scenario,
  data,
}: {
  scenario: DecisionScenario;
  data: DecisionData;
}) {
  const [Studio, setStudio] = useState<typeof StudioComponent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [action, setAction] = useState<string | undefined>();
  useEffect(() => {
    if (
      window.innerWidth >= 760 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      let cancelled = false;
      import("./Studio")
        .then((m) => {
          if (!cancelled) setStudio(() => m.Studio);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }
  }, []);
  const frame = data.frame,
    x = (v: number) => 540 + v * data.direction * 9.6,
    y = (v: number) => 350 + v * data.direction * 9.6;
  const holder = frame.agents.find((a) => a.id === scenario.passer)!;
  const index = scenarios.findIndex((s) => s.id === scenario.id);
  const launch = (id: string) => {
    if (loading) return;
    setAction(id);
    setLoading(true);
    setError(false);
    import("./Studio")
      .then((m) => setStudio(() => m.Studio))
      .catch(() => {
        setError(true);
        setLoading(false);
      });
  };
  const label = (id: string) => "#" + id.slice(1);
  if (Studio)
    return <Studio scenario={scenario} data={data} initialAction={action} />;
  return (
    <div className="decision-shell">
      <header className="decision-heading">
        <div>
          <span className="decision-kicker">MATCH REPLAY / METRICA 02</span>
          <h1>{scenario.title}</h1>
        </div>
        <div className="decision-count">
          <strong>{String(index + 1).padStart(2, "0")}</strong>
          <span> / 06</span>
        </div>
      </header>
      <div className="decision-workspace">
        <div className="decision-stage">
          <div className="decision-score">
            <span className="team-dot home-dot" /> HOME{" "}
            <b>
              {Math.floor(frame.t / 60)
                .toString()
                .padStart(2, "0")}
              :{(frame.t % 60).toFixed(1).padStart(4, "0")}
            </b>{" "}
            AWAY <span className="team-dot away-dot" />
          </div>
          <div className="decision-views">
            <button aria-pressed={true}>Tactical</button>
            <button onClick={() => launch("zoom")}>Zoom</button>
            <button onClick={() => launch("3d")}>3D</button>
          </div>
          <div
            className="decision-static-pitch"
            role="group"
            aria-label="Interactive football pitch"
          >
            <img
              src={"/data/decisions/" + scenario.id + ".svg"}
              alt="Frozen tactical pitch with three candidate receivers"
              width="1080"
              height="700"
              fetchPriority="high"
            />
            {scenario.receivers.map((id) => {
              const a = frame.agents.find((p) => p.id === id)!;
              return (
                <button
                  className="decision-static-target"
                  key={id}
                  aria-label={"Pass to " + label(id)}
                  style={{
                    left: (x(a.x) / 1080) * 100 + "%",
                    top: (y(a.y) / 700) * 100 + "%",
                  }}
                  onClick={() => launch(id)}
                />
              );
            })}
          </div>
          <div className="decision-stage-footer">
            <span>TRACKING RECONSTRUCTION · 10 HZ</span>
            <span>{frame.possession.team?.toUpperCase()} ATTACKS →</span>
          </div>
          <div className="decision-progress">
            <i style={{ width: "70%" }} />
          </div>
        </div>
        <aside className="decision-panel">
          <div className="decision-kicker">THE DECISION</div>
          <h2>Who gets the ball?</h2>
          <p>Choose the next pass for {label(scenario.passer)}.</p>
          <div className="decision-options">
            {scenario.receivers.map((id) => {
              const a = frame.agents.find((p) => p.id === id)!;
              return (
                <button key={id} onClick={() => launch(id)}>
                  <strong>{label(id)}</strong>
                  <span>
                    {Math.round(Math.hypot(a.x - holder.x, a.y - holder.y))} m
                  </span>
                  <span>↗</span>
                </button>
              );
            })}
          </div>
          {loading && <small role="status">Opening replay...</small>}
          {error && <small role="alert">Replay unavailable. Try again.</small>}
          <button className="decision-restart" onClick={() => launch("replay")}>
            ↻ Replay
          </button>
        </aside>
      </div>
      <nav className="decision-sequence" aria-label="Match situations">
        {scenarios.map((s, i) => (
          <Link
            prefetch={false}
            key={s.id}
            href={"/play/" + s.id}
            aria-current={s.id === scenario.id ? "page" : undefined}
          >
            <span>{String(i + 1).padStart(2, "0")}</span>
            <strong>{s.title}</strong>
          </Link>
        ))}
      </nav>
      <div className="decision-bottom">
        <span>Real historical player tracking · Metrica Sports</span>
        <Link prefetch={false} href={`/livemode?game=2&t=${frame.t - 8}`}>
          Open match centre ↗
        </Link>
        <Link
          prefetch={false}
          href={"/play/" + scenarios[(index + 1) % scenarios.length].id}
        >
          Next play →
        </Link>
      </div>
    </div>
  );
}
