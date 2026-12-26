"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { scenarios, type DecisionScenario } from "@/lib/decision/scenarios";
import type { DecisionData } from "@/lib/decision/data";
import { LiveEngine } from "@/lib/touchline/engine";
import { replayFrame } from "@/lib/decision/replay";
import { passOptions } from "@/lib/touchline/models";
import type { SimResult } from "@/lib/touchline/simulate";
import type { TwinExtras } from "@/components/touchline/Twin3D";
const Twin = dynamic(
  () => import("@/components/touchline/Twin3D").then((m) => m.Twin3D),
  { ssr: false },
);
const clock = (t: number) =>
  `${String(Math.floor(t / 60)).padStart(2, "0")}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const tag = (id: string) => "#" + id.replace("P", "");
export function Studio({
  data: initialData,
  scenario,
  initialAction,
}: {
  data: DecisionData;
  scenario: DecisionScenario;
  initialAction?: string;
}) {
  const [phase, setPhase] = useState<
    "intro" | "choose" | "replay" | "result" | "edit"
  >("choose");
  const [time, setTime] = useState(scenario.freeze / 10);
  const [data, setData] = useState(initialData);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const fullReplay = useRef<Promise<DecisionData> | null>(null);
  const userIntent = useRef(Boolean(initialAction));
  const loadReplay = useCallback(() => {
    if (!fullReplay.current) {
      fullReplay.current = fetch("/data/decisions/" + scenario.id + ".json")
        .then((r) => {
          if (!r.ok) throw Error("Replay unavailable");
          return r.json() as Promise<DecisionData>;
        })
        .catch((error) => {
          fullReplay.current = null;
          throw error;
        });
    }
    return fullReplay.current;
  }, [scenario.id]);
  useEffect(() => {
    if (
      initialAction ||
      window.innerWidth < 760 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    let cancelled = false;
    loadReplay()
      .then((full) => {
        if (cancelled || userIntent.current) return;
        setData(full);
        setTime(scenario.freeze / 10 - 3.5);
        setPhase("intro");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [loadReplay, scenario.freeze, initialAction]);
  const [choice, setChoice] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [shift, setShift] = useState(0);
  const [moves, setMoves] = useState<Record<string, { x: number; y: number }>>(
    {},
  );
  const [history, setHistory] = useState<
    Record<string, { x: number; y: number }>[]
  >([]);
  const drag = useRef<{
    id: string;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const [simulation, setSimulation] = useState<{
    key: string;
    result?: SimResult & { elapsedMs: number };
    error?: boolean;
  } | null>(null);
  const simulationKey = JSON.stringify([choice, shift, moves]);
  const sim =
    simulation?.key === simulationKey ? (simulation.result ?? null) : null;
  const simError = simulation?.key === simulationKey && simulation.error;
  const [view3d, setView3d] = useState(initialAction === "3d");
  const [compare, setCompare] = useState(false);
  const [cinematic, setCinematic] = useState(false);
  useEffect(() => {
    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      window.innerWidth < 760
    )
      return;
    const timer = requestAnimationFrame(() => {
      try {
        const gl = document.createElement("canvas").getContext("webgl2");
        if (!gl) return;
        const ext = gl.getExtension("WEBGL_debug_renderer_info");
        const gpu = ext
          ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
          : "";
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        if (gpu && !/swiftshader|software|llvmpipe/i.test(gpu))
          setCinematic(true);
      } catch {}
    });
    return () => cancelAnimationFrame(timer);
  }, []);
  const [zoom, setZoom] = useState(initialAction === "zoom");
  const [completed, setCompleted] = useState(0);
  const [summary, setSummary] = useState<{
    agreement: number;
    meanDistance: number;
    meanCompletion: number;
    meanThreat: number;
  } | null>(null);
  useEffect(() => {
    const timer = requestAnimationFrame(() => {
      try {
        setCompleted(
          scenarios.filter((s) =>
            localStorage.getItem("gameplan-decision-" + s.id),
          ).length,
        );
      } catch {}
    });
    return () => cancelAnimationFrame(timer);
  }, []);
  const freeze = scenario.freeze / 10,
    end = scenario.end / 10;
  const current = replayFrame(data.frames, time);
  const defender = data.frame.possession.team === "home" ? "away" : "home";
  const edited = useMemo(
    () =>
      data.frame.agents.map((a) => {
        const shifted =
          a.team === defender && a.id !== data.info.goalkeepers?.[defender]
            ? {
                ...a,
                x: Math.max(
                  -52.5,
                  Math.min(52.5, a.x - shift * data.direction),
                ),
              }
            : a;
        return moves[a.id]
          ? { ...shifted, ...moves[a.id], vx: 0, vy: 0 }
          : shifted;
      }),
    [data, defender, shift, moves],
  );
  const options = useMemo(
    () =>
      passOptions(
        data.frame,
        data.info,
        data.model,
        data.xt,
        data.direction,
        edited,
      ),
    [data, edited],
  );
  const selected = options.find((o) => o.to === choice);
  const actual = options.find((o) => o.to === scenario.actual);
  const active = phase === "choose" || phase === "edit";
  const show3d =
    view3d || (cinematic && (phase === "intro" || phase === "replay"));
  const engine = useMemo(() => {
    if (!show3d) return null;
    const e = new LiveEngine(data.info, "simulated-live");
    data.frames.forEach((f) => e.ingest(f, 0));
    return e;
  }, [data, show3d]);
  const agents = phase === "edit" ? edited : current.agents;
  const target = active
    ? (preview ?? choice)
    : phase === "result"
      ? choice
      : null;
  const holder = agents.find((a) => a.id === scenario.passer);

  const extras = useRef<TwinExtras>({ pc: null, options: [], forecasts: [] });
  const timeRef = useRef(time);
  timeRef.current = time;
  useEffect(() => {
    if (phase !== "intro" && phase !== "replay") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const raf = requestAnimationFrame(() => {
        setTime(phase === "intro" ? freeze : end);
        setPhase(phase === "intro" ? "choose" : "result");
      });
      return () => cancelAnimationFrame(raf);
    }
    let raf = 0,
      previous = performance.now(),
      lastDraw = previous,
      cursor = timeRef.current;
    const limit = phase === "intro" ? freeze : end;
    function tick(now: number) {
      cursor = Math.min(
        limit,
        cursor +
          Math.min(0.08, (now - previous) / 1000) *
            (phase === "replay" ? 0.65 : 1),
      );
      previous = now;
      timeRef.current = cursor;
      if (now - lastDraw >= 32 || cursor >= limit) {
        setTime(cursor);
        lastDraw = now;
      }
      if (cursor >= limit) setPhase(phase === "intro" ? "choose" : "result");
      else raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, freeze, end]);
  useEffect(() => {
    if (!choice) return;
    let worker: Worker | undefined;
    const timer = window.setTimeout(() => {
      worker = new Worker(
        new URL("../../lib/decision/simulation.worker.ts", import.meta.url),
      );
      worker.onmessage = (e) =>
        setSimulation({ key: simulationKey, result: e.data });
      worker.onerror = () => setSimulation({ key: simulationKey, error: true });
      worker.postMessage({
        data,
        target: choice,
        shift,
        moves,
        seed: scenario.freeze,
      });
    }, 80);
    return () => {
      window.clearTimeout(timer);
      worker?.terminate();
    };
  }, [data, choice, shift, moves, scenario.freeze, simulationKey]);
  const index = scenarios.findIndex((s) => s.id === scenario.id);
  useEffect(() => {
    if (completed !== scenarios.length) return;
    let cancelled = false;
    Promise.all(
      scenarios.map(async (s) => {
        const id = localStorage.getItem("gameplan-decision-" + s.id);
        const r = await fetch("/data/decisions/" + s.id + ".json");
        if (!r.ok) throw Error("Missing replay");
        const d: DecisionData = await r.json();
        return {
          actual: s.actual,
          id,
          option: passOptions(d.frame, d.info, d.model, d.xt, d.direction).find(
            (o) => o.to === id,
          ),
        };
      }),
    )
      .then((rows) => {
        if (cancelled) return;
        const options = rows.flatMap((r) => (r.option ? [r.option] : []));
        if (!options.length) return;
        setSummary({
          agreement: rows.filter((r) => r.id === r.actual).length,
          meanDistance:
            options.reduce((sum, o) => sum + o.dist, 0) / options.length,
          meanCompletion:
            options.reduce((sum, o) => sum + o.p, 0) / options.length,
          meanThreat:
            options.reduce((sum, o) => sum + o.value, 0) / options.length,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [completed, choice]);
  async function choose(id: string) {
    userIntent.current = true;
    if (!scenario.receivers.some((r) => r === id) || loading) return;
    setChoice(id);
    if (phase === "choose") {
      setLoading(true);
      setLoadError("");
      try {
        setData(await loadReplay());
      } catch {
        setLoadError("Replay unavailable. Choose a receiver to retry.");
        setLoading(false);
        return;
      }
      setLoading(false);
      setTime(freeze);
      setPhase("replay");
      try {
        localStorage.setItem("gameplan-decision-" + scenario.id, id);
        setCompleted(
          scenarios.filter((s) =>
            localStorage.getItem("gameplan-decision-" + s.id),
          ).length,
        );
      } catch {}
    }
  }
  useEffect(() => {
    if (!initialAction || initialAction === "3d" || initialAction === "zoom")
      return;
    let cancelled = false;
    loadReplay()
      .then((full) => {
        if (cancelled) return;
        setData(full);
        if (initialAction === "replay") {
          setTime(scenario.freeze / 10 - 3.5);
          setPhase("intro");
        } else {
          setChoice(initialAction);
          setTime(scenario.freeze / 10);
          setPhase("replay");
          try {
            localStorage.setItem(
              "gameplan-decision-" + scenario.id,
              initialAction,
            );
            setCompleted(
              scenarios.filter((s) =>
                localStorage.getItem("gameplan-decision-" + s.id),
              ).length,
            );
          } catch {}
        }
      })
      .catch(() => setLoadError("Replay unavailable. Please try again."));
    return () => {
      cancelled = true;
    };
  }, [initialAction, loadReplay, scenario]);
  const X = (x: number) => 540 + x * data.direction * 9.6;
  const Y = (y: number) => 350 + y * data.direction * 9.6;
  const relevant = data.frame.agents.filter(
    (a) =>
      a.id === scenario.passer || scenario.receivers.some((r) => r === a.id),
  );
  const cameraCentre: [number, number] = [
    relevant.reduce((sum, player) => sum + player.x, 0) / relevant.length,
    relevant.reduce((sum, player) => sum + player.y, 0) / relevant.length,
  ];
  const left = Math.max(0, Math.min(...relevant.map((a) => X(a.x))) - 100);
  const crop = zoom
    ? `${Math.min(left, 500)} 0 ${1080 - Math.min(left, 500)} 700`
    : "0 0 1080 700";
  const line = edited
    .filter((a) => a.team === defender)
    .map((a) => a.x * data.direction)
    .sort((a, b) => b - a)[1];
  return (
    <div className="decision-shell">
      <header className="decision-heading">
        <div>
          <span className="decision-kicker">
            MATCH REPLAY <span> / </span> METRICA 02
          </span>
          <h1>{scenario.title}</h1>
        </div>
        <div className="decision-count">
          <strong>{String(index + 1).padStart(2, "0")}</strong>
          <span> / 06</span>
          <small className="decision-completed">{completed} played</small>
        </div>
      </header>
      <div className="decision-workspace">
        <div className="decision-stage">
          <div className="decision-score">
            <span className="team-dot home-dot" /> HOME <b>{clock(time)}</b>{" "}
            AWAY <span className="team-dot away-dot" />
          </div>
          <div className="decision-views">
            <button
              aria-pressed={!show3d}
              onClick={() => {
                setView3d(false);
                setCinematic(false);
              }}
            >
              Tactical
            </button>
            <button
              aria-pressed={zoom}
              disabled={show3d}
              onClick={() => setZoom((z) => !z)}
            >
              Zoom
            </button>
            <button
              aria-pressed={show3d}
              disabled={phase === "edit"}
              onClick={() => {
                const c = document.createElement("canvas");
                if (c.getContext("webgl2")) setView3d(true);
              }}
            >
              3D
            </button>
          </div>
          {show3d && phase !== "edit" ? (
            <div className="decision-twin">
              <Twin
                engine={engine}
                version={engine?.length ?? 0}
                getT={() => timeRef.current}
                selected={target}
                onSelect={(id) => {
                  if (id && active) choose(id);
                }}
                overlays={{
                  control: false,
                  trails: false,
                  options: false,
                  forecast: false,
                  lines: false,
                  labels: true,
                }}
                camera="decision"
                decisionCamera={{...scenario.shot, freeze, end, direction: data.direction, centre: cameraCentre}}
                extras={extras}
              />
            </div>
          ) : (
            <svg
              className="decision-pitch"
              viewBox={crop}
              role="group"
              aria-label="Interactive football pitch"
            >
              <defs>
                <linearGradient id="grass" x2="1" y2="1">
                  <stop stopColor="#245b41" />
                  <stop offset="1" stopColor="#103b2b" />
                </linearGradient>
                <pattern
                  id="mow"
                  width="160"
                  height="700"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="80" height="700" fill="#fff" opacity=".035" />
                </pattern>
                <filter id="playerShadow">
                  <feDropShadow
                    dx="0"
                    dy="3"
                    stdDeviation="3"
                    floodOpacity=".55"
                  />
                </filter>
                <marker
                  id="arrow"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M0 0L8 4L0 8Z" fill="#d3fa52" />
                </marker>
              </defs>
              <rect width="1080" height="700" fill="url(#grass)" />
              <rect width="1080" height="700" fill="url(#mow)" />
              <g
                fill="none"
                stroke="#e9f1d9"
                strokeOpacity=".56"
                strokeWidth="2"
              >
                <rect x="36" y="24" width="1008" height="652" />
                <path d="M540 24V676" />
                <circle cx="540" cy="350" r="88" />
                <rect x="36" y="156" width="158.4" height="388" />
                <rect x="885.6" y="156" width="158.4" height="388" />
                <rect x="36" y="262" width="53" height="176" />
                <rect x="991" y="262" width="53" height="176" />
                <rect x="16" y="315" width="20" height="70" />
                <rect x="1044" y="315" width="20" height="70" />
                <path d="M194 280A88 88 0 0 1 194 420M886 280A88 88 0 0 0 886 420" />
              </g>
              <g fill="#e9f1d9">
                <circle cx="540" cy="350" r="3" />
                <circle cx="142" cy="350" r="3" />
                <circle cx="938" cy="350" r="3" />
              </g>
              {phase === "edit" && (
                <line
                  x1={540 + line * 9.6}
                  x2={540 + line * 9.6}
                  y1="24"
                  y2="676"
                  stroke="#f7c966"
                  strokeWidth="3"
                  strokeDasharray="9 6"
                />
              )}
              {holder &&
                active &&
                scenario.receivers.map((id) => {
                  const r = agents.find((a) => a.id === id);
                  return (
                    r && (
                      <line
                        key={id}
                        x1={X(holder.x)}
                        y1={Y(holder.y)}
                        x2={X(r.x)}
                        y2={Y(r.y)}
                        stroke="#d3fa52"
                        strokeOpacity={target === id ? 1 : 0.35}
                        strokeWidth={target === id ? 3 : 1.7}
                        strokeDasharray={target === id ? "none" : "6 6"}
                        markerEnd={target === id ? "url(#arrow)" : undefined}
                      />
                    )
                  );
                })}
              {phase === "result" &&
                compare &&
                holder &&
                [scenario.actual, choice]
                  .filter((id, i, all) => id && all.indexOf(id) === i)
                  .map((id) => {
                    const passTarget = data.frame.agents.find(
                      (a) => a.id === id,
                    );
                    return (
                      passTarget && (
                        <line
                          key={id}
                          x1={X(holder.x)}
                          y1={Y(holder.y)}
                          x2={X(passTarget.x)}
                          y2={Y(passTarget.y)}
                          stroke={
                            id === scenario.actual ? "#fcf5e4" : "#d3fa52"
                          }
                          strokeWidth="3"
                          strokeDasharray={
                            id === scenario.actual ? "none" : "7 5"
                          }
                        />
                      )
                    );
                  })}
              {phase === "edit" &&
                sim &&
                sim.samples
                  .filter((_, i) => i % 5 === 0)
                  .map((sample, i) => (
                    <circle
                      key={i}
                      cx={X(sample.ix ?? sample.tx)}
                      cy={Y(sample.iy ?? sample.ty)}
                      r="2.5"
                      fill={
                        sample.outcome === "complete" ||
                        sample.outcome === "loose-won"
                          ? "#d3fa52"
                          : "#ff806e"
                      }
                      opacity=".5"
                    />
                  ))}
              {[...agents]
                .sort(
                  (a, b) =>
                    Number(scenario.receivers.some((r) => r === a.id)) -
                    Number(scenario.receivers.some((r) => r === b.id)),
                )
                .map((a) => {
                  const candidate =
                    active && scenario.receivers.some((r) => r === a.id);
                  return (
                    <g
                      key={a.id}
                      transform={`translate(${X(a.x)} ${Y(a.y)})`}
                      role={candidate ? "button" : undefined}
                      aria-label={
                        candidate ? "Pass to " + tag(a.id) : undefined
                      }
                      tabIndex={candidate ? 0 : undefined}
                      onPointerDown={(e) => {
                        if (phase !== "edit" || a.id === scenario.passer)
                          return;
                        drag.current = {
                          id: a.id,
                          startX: e.clientX,
                          startY: e.clientY,
                          moved: false,
                        };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const d = drag.current;
                        if (!d || d.id !== a.id) return;
                        if (
                          !d.moved &&
                          Math.hypot(
                            e.clientX - d.startX,
                            e.clientY - d.startY,
                          ) < 5
                        )
                          return;
                        if (!d.moved) {
                          setHistory((h) => [...h, moves]);
                          d.moved = true;
                        }
                        const svg = e.currentTarget.ownerSVGElement;
                        const matrix = svg?.getScreenCTM();
                        if (!matrix) return;
                        const pt = new DOMPoint(
                          e.clientX,
                          e.clientY,
                        ).matrixTransform(matrix.inverse());
                        setMoves((m) => ({
                          ...m,
                          [a.id]: {
                            x: Math.max(
                              -52.5,
                              Math.min(
                                52.5,
                                ((pt.x - 540) / 9.6) * data.direction,
                              ),
                            ),
                            y: Math.max(
                              -34,
                              Math.min(
                                34,
                                ((pt.y - 350) / 9.6) * data.direction,
                              ),
                            ),
                          },
                        }));
                      }}
                      onPointerUp={() => {
                        if (drag.current?.moved) {
                          setTimeout(() => {
                            drag.current = null;
                          }, 0);
                        } else drag.current = null;
                      }}
                      onPointerCancel={() => {
                        drag.current = null;
                      }}
                      onClick={() => {
                        if (candidate && !drag.current?.moved) choose(a.id);
                      }}
                      onKeyDown={(e) => {
                        if (candidate && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          choose(a.id);
                        }
                      }}
                      onMouseEnter={() => candidate && setPreview(a.id)}
                      onMouseLeave={() => setPreview(null)}
                      className={
                        phase === "edit" && a.id !== scenario.passer
                          ? "decision-player decision-drag"
                          : candidate
                            ? "decision-player"
                            : undefined
                      }
                    >
                      {candidate && (
                        <circle
                          r="23"
                          stroke="#d3fa52"
                          strokeWidth={target === a.id ? 4 : 2}
                          fill="#d3fa52"
                          fillOpacity=".14"
                        />
                      )}
                      <circle
                        r={candidate ? 14 : 11}
                        fill={a.team === "home" ? "#ed694e" : "#5688e9"}
                        stroke={a.id === scenario.passer ? "#fff" : "#132b23"}
                        strokeWidth="2"
                        filter="url(#playerShadow)"
                      />
                      <text
                        fill="white"
                        fontSize={candidate ? 12 : 10}
                        fontWeight="800"
                        textAnchor="middle"
                        dy="4"
                      >
                        {a.jersey ?? a.id.slice(1)}
                      </text>
                    </g>
                  );
                })}
              {current.ball && (
                <circle
                  cx={X(current.ball.x)}
                  cy={Y(current.ball.y)}
                  r="5"
                  fill="#fff"
                  stroke="#17251d"
                  strokeWidth="1.5"
                />
              )}
            </svg>
          )}
          <div className="decision-stage-footer">
            <span>TRACKING RECONSTRUCTION · 10 HZ</span>
            <span>{data.frame.possession.team?.toUpperCase()} ATTACKS →</span>
          </div>
          <div className="decision-progress">
            <i
              style={{
                width: `${Math.max(0, Math.min(100, (100 * (time - freeze + 3.5)) / (end - freeze + 3.5)))}%`,
              }}
            />
          </div>
        </div>
        <aside className="decision-panel" data-simulation-ms={sim?.elapsedMs}>
          <div className="decision-kicker">
            {phase === "intro"
              ? "WATCH THE BUILD-UP"
              : phase === "choose"
                ? "THE DECISION"
                : phase === "replay"
                  ? "RECORDED PLAY"
                  : phase === "edit"
                    ? "COUNTERFACTUAL"
                    : "MATCH OUTCOME"}
          </div>
          <h2>
            {phase === "intro"
              ? "Read the play."
              : phase === "choose"
                ? "Who gets the ball?"
                : phase === "replay"
                  ? "Watch what happened."
                  : phase === "edit"
                    ? "Move the defence."
                    : scenario.outcome}
          </h2>
          {phase === "intro" ? (
            <>
              <p>Follow the ball and watch the space open up.</p>
              <button
                className="decision-primary"
                onClick={() => {
                  setTime(freeze);
                  setPhase("choose");
                }}
              >
                Skip to decision →
              </button>
            </>
          ) : phase === "choose" ? (
            <>
              <p>Choose the next pass for {tag(scenario.passer)}.</p>
              <div className="decision-options">
                {scenario.receivers.map((id) => (
                  <button
                    key={id}
                    onFocus={() => setPreview(id)}
                    onBlur={() => setPreview(null)}
                    onMouseEnter={() => setPreview(id)}
                    onMouseLeave={() => setPreview(null)}
                    onClick={() => choose(id)}
                  >
                    <strong>{tag(id)}</strong>
                    <span>
                      {Math.round(options.find((o) => o.to === id)!.dist)} m
                    </span>
                    <span>↗</span>
                  </button>
                ))}
              </div>
            </>
          ) : phase === "replay" ? (
            <>
              <p>Your choice · {tag(choice!)}</p>
              <button
                className="decision-primary"
                onClick={() => {
                  setTime(end);
                  setPhase("result");
                }}
              >
                Reveal outcome →
              </button>
            </>
          ) : (
            <>
              <p>
                Recorded pass {tag(scenario.passer)} → {tag(scenario.actual)} ·{" "}
                {scenario.outcome}
              </p>
              <div className="decision-metrics">
                <div>
                  <span>Your choice</span>
                  <strong>{tag(choice!)}</strong>
                </div>
                <div>
                  <span>Estimated completion</span>
                  <strong>
                    {selected?.offside
                      ? "Offside"
                      : Math.round((selected?.p ?? 0) * 100) + "%"}
                  </strong>
                </div>
                <div>
                  <span>
                    {phase === "edit"
                      ? "Edited recorded receiver"
                      : "Recorded receiver estimate"}
                  </span>
                  <strong>{Math.round((actual?.p ?? 0) * 100)}%</strong>
                </div>
                <div>
                  <span>Simulated retention</span>
                  <strong>
                    {sim
                      ? Math.round(sim.completion * 100) + "%"
                      : simError
                        ? "Unavailable"
                        : "…"}
                  </strong>
                </div>
                <div>
                  <span>Direct completions</span>
                  <strong>
                    {sim
                      ? Math.round((sim.counts.complete / sim.n) * 100) + "%"
                      : "…"}
                  </strong>
                </div>
                <div>
                  <span>Expected net threat</span>
                  <strong>{sim ? sim.meanValue.toFixed(3) : "…"}</strong>
                </div>
              </div>
              {phase === "edit" ? (
                <>
                  <label className="decision-slider">
                    Defensive line{" "}
                    <b>
                      {shift > 0 ? "+" : ""}
                      {shift} m
                    </b>
                    <input
                      type="range"
                      min="-5"
                      max="5"
                      step="1"
                      value={shift}
                      onChange={(e) => setShift(+e.target.value)}
                    />
                  </label>
                  <div className="decision-options">
                    {scenario.receivers.map((id) => (
                      <button
                        key={id}
                        aria-pressed={choice === id}
                        onClick={() => choose(id)}
                      >
                        {tag(id)}{" "}
                        <span>
                          {options.find((o) => o.to === id)?.offside
                            ? "Offside"
                            : "Pass"}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p>Drag any outfield player to test a new shape.</p>
                  <div className="decision-edit-actions">
                    <button
                      disabled={!history.length}
                      onClick={() => {
                        setMoves(history.at(-1) ?? {});
                        setHistory((h) => h.slice(0, -1));
                      }}
                    >
                      Undo move
                    </button>
                    <button
                      onClick={() => {
                        setShift(0);
                        setMoves({});
                        setHistory([]);
                      }}
                    >
                      Reset shape
                    </button>
                  </div>
                </>
              ) : (
                <button
                  className="decision-primary"
                  onClick={() => {
                    setTime(freeze);
                    setView3d(false);
                    setPhase("edit");
                  }}
                >
                  Move the defence →
                </button>
              )}
              {phase === "result" && (
                <button
                  className="decision-export"
                  aria-pressed={compare}
                  onClick={() => {
                    setCompare(!compare);
                    setView3d(false);
                    setTime(compare ? end : freeze);
                  }}
                >
                  {compare ? "Show recorded outcome" : "Compare passing lanes"}
                </button>
              )}
              {phase === "result" && compare && (
                <small>
                  White: recorded pass. Citron dashed: your selection.
                </small>
              )}
              <small>
                Model estimates · 1,000 physics trials · recorded outcome from
                Metrica annotations.
              </small>
            </>
          )}
          {loading && <small role="status">Loading recorded play?</small>}
          {loadError && <small role="alert">{loadError}</small>}
          {(phase === "result" || phase === "edit") && !view3d && (
            <button
              className="decision-export"
              onClick={() => {
                const svg = document.querySelector(".decision-pitch");
                if (!svg) return;
                const clone = svg.cloneNode(true) as SVGElement;
                clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
                clone.setAttribute("width", "1080");
                clone.setAttribute("height", "700");
                const url = URL.createObjectURL(
                  new Blob([new XMLSerializer().serializeToString(clone)], {
                    type: "image/svg+xml",
                  }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = scenario.id + ".svg";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download tactical board ↓
            </button>
          )}
          <button
            className="decision-restart"
            onClick={async () => {
              userIntent.current = true;
              setLoading(true);
              setLoadError("");
              try {
                setData(await loadReplay());
              } catch {
                setLoadError("Replay unavailable. Try again.");
                setLoading(false);
                return;
              }
              setLoading(false);
              setChoice(null);
              setCompare(false);
              setShift(0);
              setMoves({});
              setHistory([]);
              setTime(freeze - 3.5);
              setPhase("intro");
            }}
          >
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
      {summary && (
        <section className="decision-summary">
          <h2>Your six decisions</h2>
          <div>
            <span>Recorded receiver agreement</span>
            <strong>{summary.agreement} / 6</strong>
          </div>
          <div>
            <span>Mean pass distance</span>
            <strong>{summary.meanDistance.toFixed(1)} m</strong>
          </div>
          <div>
            <span>Mean estimated completion</span>
            <strong>{Math.round(summary.meanCompletion * 100)}%</strong>
          </div>
          <div>
            <span>Mean expected net threat</span>
            <strong>{summary.meanThreat.toFixed(3)}</strong>
          </div>
        </section>
      )}
      <div className="decision-bottom">
        <span>Real historical player tracking · Metrica Sports</span>
        <Link prefetch={false} href={`/livemode?game=2&t=${freeze - 8}`}>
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
