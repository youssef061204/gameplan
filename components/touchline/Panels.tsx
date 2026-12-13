"use client";
import { useEffect, useMemo, useState } from "react";
import type { LiveEngine } from "@/lib/touchline/engine";
import type { Agent, GameFrame } from "@/lib/touchline/schema";
import { passOptions, pitchControl, type Forecast, type PassOption, type PCGrid } from "@/lib/touchline/models";
import { editState, simulatePass, type SimResult } from "@/lib/touchline/simulate";
import { ask, rephraseLocal, SUGGESTIONS, type Answer } from "@/lib/touchline/analyst";
import { fmtClock, label } from "@/lib/touchline/view";
import { TacticalPitch, type PitchLayers } from "./TacticalPitch";
import type { Models } from "./LiveMode";

const Box = ({ title, children, right, className = "" }: { title: string; children: React.ReactNode; right?: React.ReactNode; className?: string }) => (
  <section className={`rounded-2xl border border-line bg-panel p-4 ${className}`}>
    <div className="mb-3 flex items-center justify-between gap-3"><h3 className="text-[11px] font-semibold uppercase tracking-widest text-muted">{title}</h3>{right}</div>
    {children}
  </section>
);

function Toggles<T extends Record<string, boolean | unknown>>({ value, onChange, names }: { value: T; onChange: (v: T) => void; names: Partial<Record<keyof T, string>> }) {
  return (
    <div className="flex flex-wrap gap-1">
      {(Object.keys(names) as (keyof T)[]).map((k) => (
        <button key={String(k)} onClick={() => onChange({ ...value, [k]: !value[k] })} className={`rounded-lg border px-2.5 py-1 text-xs ${value[k] ? "border-accent/60 bg-accent/10 text-text" : "border-line text-muted hover:text-text"}`}>{names[k]}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Tactical Lab
export function TacticalLab({ engine, frame, pc, options, selected, onSelect }: { engine: LiveEngine; frame: GameFrame; pc: PCGrid | null; options: PassOption[]; selected: string | null; onSelect: (id: string | null) => void }) {
  const [layers, setLayers] = useState<PitchLayers>({ control: true, options: true, lines: true, hulls: false, network: false, trails: false, overloads: false, gaps: true });
  const sh = engine.shapes(frame);
  const info = engine.info;
  const fm = engine.formations.filter((f) => f.t <= frame.t).slice(-24);
  const tl = engine.timeline.filter((p) => p.t <= frame.t);
  const homeCtl = pc ? Array.from(pc.home).reduce((s, v) => s + v, 0) / pc.home.length : null;
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="space-y-3">
        <Box title={`Tactical board · ${fmtClock(frame.t)}`} right={<Toggles value={layers} onChange={setLayers} names={{ control: "Pitch control", options: "Passing lanes", lines: "Defensive lines", gaps: "Defensive gaps", hulls: "Team shape", overloads: "Overloads", network: "Pass network", trails: "Trails" }} />}>
          <TacticalPitch engine={engine} frame={frame} layers={layers} pc={pc} options={options} selected={selected} onSelect={onSelect} />
          <p className="mt-2 text-[11px] text-muted">Pitch control: Spearman (2018) physics model, {pc ? `${pc.ms.toFixed(1)} ms per frame` : "off"} on a 32×21 grid. Passing lanes: trained completion probability for every teammate of the ball carrier. Gaps: largest empty circles inside the defending team&apos;s block.</p>
        </Box>
        <Box title="Line height and compactness over time">
          <Spark tl={tl} engine={engine} />
        </Box>
      </div>
      <aside className="space-y-3">
        <Box title="Team structure now">
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted"><th className="text-left font-normal" /><th className="text-right font-normal" style={{ color: info.teams.home.color }}>{info.teams.home.name}</th><th className="text-right font-normal" style={{ color: info.teams.away.color }}>{info.teams.away.name}</th></tr></thead>
            <tbody>
              {([
                ["Players tracked", (s: typeof sh.home) => s?.n],
                ["Width (m)", (s: typeof sh.home) => s?.width.toFixed(1)],
                ["Depth (m)", (s: typeof sh.home) => s?.depth.toFixed(1)],
                ["Area (m²)", (s: typeof sh.home) => s?.area.toFixed(0)],
                ["Last line from goal (m)", (s: typeof sh.home) => s?.lineHeight?.toFixed(1)],
                ["Highest player (m)", (s: typeof sh.home) => s?.highLine?.toFixed(1)],
                ["Mean spacing (m)", (s: typeof sh.home) => s?.spacing.toFixed(1)],
                ["Centroid x (m)", (s: typeof sh.home) => s?.cx.toFixed(1)],
              ] as const).map(([l, f]) => (
                <tr key={l} className="border-t border-line/60"><td className="py-1 text-muted">{l}</td><td className="text-right">{f(sh.home) ?? "–"}</td><td className="text-right">{f(sh.away) ?? "–"}</td></tr>
              ))}
              {homeCtl !== null && <tr className="border-t border-line/60"><td className="py-1 text-muted">Pitch controlled</td><td className="text-right">{(homeCtl * 100).toFixed(0)}%</td><td className="text-right">{((1 - homeCtl) * 100).toFixed(0)}%</td></tr>}
            </tbody>
          </table>
        </Box>
        <Box title="Formation timeline (30 s windows)">
          <div className="space-y-1 text-xs">
            {fm.slice(-10).reverse().map((f) => (
              <div key={f.t} className="flex justify-between tabular-nums"><span className="text-muted">{fmtClock(f.t)}</span><span style={{ color: info.teams.home.color }}>{f.home ?? "–"}</span><span style={{ color: info.teams.away.color }}>{f.away ?? "–"}</span></div>
            ))}
            {!fm.length && <p className="text-muted">Needs ~30 s of play.</p>}
          </div>
          <p className="mt-2 text-[10px] text-muted">Clustered from each outfield player&apos;s average depth. Describes shape, not instructions.</p>
        </Box>
      </aside>
    </div>
  );
}

function Spark({ tl, engine }: { tl: LiveEngine["timeline"]; engine: LiveEngine }) {
  const pts = tl.slice(-600);
  if (pts.length < 3) return <p className="text-xs text-muted">Collecting…</p>;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  const X = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * 1000;
  const line = (k: "homeLine" | "awayLine", max: number) => pts.filter((p) => p[k] !== null).map((p, i) => `${i ? "L" : "M"}${X(p.t)},${100 - ((p[k] as number) / max) * 100}`).join("");
  const area = (k: "homeArea" | "awayArea") => pts.map((p, i) => `${i ? "L" : "M"}${X(p.t)},${100 - (p[k] / 2500) * 100}`).join("");
  return (
    <div>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-24 w-full">
        <path d={line("homeLine", 60)} fill="none" stroke={engine.info.teams.home.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <path d={line("awayLine", 60)} fill="none" stroke={engine.info.teams.away.color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <path d={area("homeArea")} fill="none" stroke={engine.info.teams.home.color} strokeDasharray="4 4" opacity={0.5} vectorEffect="non-scaling-stroke" />
        <path d={area("awayArea")} fill="none" stroke={engine.info.teams.away.color} strokeDasharray="4 4" opacity={0.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <p className="text-[10px] text-muted">Solid: last defensive line (0–60 m from own goal). Dashed: outfield area (0–2,500 m²). Last {Math.round((t1 - t0) / 60)} min.</p>
    </div>
  );
}

// ------------------------------------------------------------------ Futures Arena
export function FuturesArena({ engine, frame: liveFrame, models, selected, onSelect, live, onFreeze }: { engine: LiveEngine; frame: GameFrame; models: Models; forecasts: Forecast[]; selected: string | null; onSelect: (id: string | null) => void; live: boolean; onFreeze: () => void }) {
  const [frozen, setFrozen] = useState<GameFrame | null>(null);
  const frame = frozen ?? liveFrame;
  const [moves, setMoves] = useState<Record<string, { x: number; y: number }>>({});
  const [shift, setShift] = useState(0);
  const [target, setTarget] = useState<string | null>(null);
  const [sim, setSim] = useState<SimResult | null>(null);
  const [allPlayers, setAllPlayers] = useState(false);
  const edited = Object.keys(moves).length > 0 || shift !== 0;
  const holder = frame.agents.find((a) => a.id === frame.possession.playerId);
  const att = holder?.team === "home" || holder?.team === "away" ? holder.team : null;
  const def = att ? (att === "home" ? "away" : "home") : null;
  const agents: Agent[] = useMemo(() => {
    let ag = frame.agents;
    if (def && shift) ag = editState(ag, { shift: { team: def, dx: shift, dir: engine.attackDir(def, frame.period) } });
    for (const [id, p] of Object.entries(moves)) ag = editState(ag, { move: { id, x: p.x, y: p.y } });
    return ag;
  }, [frame, moves, shift, def, engine]);
  const fr = useMemo(() => ({ ...frame, agents }), [frame, agents]);
  const pc = useMemo(() => pitchControl(fr, engine.info), [fr, engine]);
  const options = useMemo(() => (models.pass && models.xt && att ? passOptions(fr, engine.info, models.pass, models.xt, engine.attackDir(att, frame.period)) : []), [fr, models, att, engine, frame.period]);
  const forecasts = useMemo(() => {
    if (!models.forecaster || edited) return [];
    const fm = models.forecaster.meta;
    const samples = Array.from({ length: fm.H }, (_, k) => { const m = engine.positionsNear(frame.t - (fm.H - 1 - k) * fm.dt); const out = new Map(m); if (m.ball) out.set("__ball", m.ball); return out; });
    const teams = new Map(frame.agents.filter((a) => a.team === "home" || a.team === "away").map((a) => [a.id, a.team as "home" | "away"]));
    const ids = allPlayers ? undefined : [...(selected ? [selected] : []), ...(holder ? [holder.id] : []), "__ball"];
    return models.forecaster.predict(samples, teams, (tm) => engine.attackDir(tm, frame.period), ids);
  }, [models.forecaster, frame, engine, selected, holder, allPlayers, edited]);
  useEffect(() => { setSim(null); }, [frame.i, moves, shift]);

  const run = (to: string) => {
    if (!holder || !att || !models.xt) return;
    setTarget(to);
    setSim(simulatePass(fr, engine.info, models.xt, holder.id, to, engine.attackDir(att, frame.period), 400, 7 + frame.i, agents));
  };
  // what actually happened next (only knowable when looking at the past)
  const observed = useMemo(() => {
    if (!holder) return null;
    if (engine.liveT - frame.t < 6) return { pending: true as const };
    const nxt = engine.events.find((e) => e.t >= frame.t - 0.2 && e.t <= frame.t + 6 && e.from === holder.id && (e.kind === "pass" || e.kind === "pass-failed" || e.kind === "shot"));
    return nxt ? { pending: false as const, ev: nxt } : { pending: false as const, ev: null };
  }, [engine, frame.t, holder, engine.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // freeze on the latest moment (within 30 s) where a player actually had the ball
  const freeze = () => {
    onFreeze();
    let f = liveFrame;
    for (let i = liveFrame.i; i >= 0 && liveFrame.t - engine.timeAt(i) <= 30; i--) {
      const g = engine.frameAt(i);
      if (g.possession.playerId) { f = g; break; }
    }
    setFrozen(f);
  };
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
      <div className="space-y-3">
        <Box title={`${frozen ? "Frozen" : live ? "Live" : "Replay"} state · ${fmtClock(frame.t)}${edited ? " · edited (what-if)" : ""}`} right={
          <div className="flex flex-wrap gap-1.5">
            {frozen ? <button onClick={() => { setFrozen(null); setMoves({}); setShift(0); }} className="rounded-lg border border-line px-2.5 py-1 text-xs">Unfreeze</button>
              : <button onClick={freeze} className="rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-bg">Freeze this moment</button>}
            <button onClick={() => setAllPlayers(!allPlayers)} className={`rounded-lg border px-2.5 py-1 text-xs ${allPlayers ? "border-accent/60 text-text" : "border-line text-muted"}`}>Forecast all players</button>
            {edited && <button onClick={() => { setMoves({}); setShift(0); }} className="rounded-lg border border-line px-2.5 py-1 text-xs">Reset edits</button>}
          </div>
        }>
          <TacticalPitch engine={engine} frame={fr} agents={agents} layers={{ control: true, options: !sim, forecast: true }} pc={pc} options={options} forecasts={forecasts} sim={sim} selected={selected}
            onSelect={onSelect} draggable={!!frozen} onDrag={(id, x, y) => setMoves((m) => ({ ...m, [id]: { x, y } }))} />
          <p className="mt-2 text-[11px] text-muted">
            {frozen ? "Drag any player to ask “what if they were here?”. Pitch control and pass probabilities update instantly." : "Freeze a moment to edit it."} Forecast lines are the trained MLP-K model&apos;s most likely futures (thicker = more likely) with calibrated 50% (solid) and 90% (dashed) circles at 1 s and 3 s; the dot marks the 5 s forecast. {edited ? "Forecasts are hidden on edited states: the model only saw real histories." : ""}
          </p>
        </Box>
        {def && (
          <Box title={`What if ${engine.info.teams[def].name} pressed higher / dropped deeper?`}>
            <div className="flex items-center gap-3 text-sm">
              <span className="text-muted">deeper</span>
              <input type="range" min={-12} max={12} step={1} value={shift} disabled={!frozen} onChange={(e) => setShift(Number(e.target.value))} className="flex-1 accent-[var(--accent)]" />
              <span className="text-muted">higher</span>
              <span className="w-14 text-right tabular-nums">{shift > 0 ? "+" : ""}{shift} m</span>
            </div>
            <p className="mt-1 text-[11px] text-muted">Shifts the whole defending unit along the pitch (freeze first). The pass options and pitch control recompute on the edited state.</p>
          </Box>
        )}
      </div>
      <aside className="space-y-3">
        <Box title={holder ? `Decision: ${label(engine, holder.id)} on the ball` : "Decision"}>
          {!holder && <p className="text-sm text-muted">The ball is in flight or loose right now. Press “Freeze this moment” to snap to the latest moment a player had it.</p>}
          {holder && (
            <div className="space-y-1">
              <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 text-[10px] uppercase tracking-wider text-muted"><span>Option</span><span>Complete</span><span>xT gain</span><span>Value</span></div>
              {options.slice(0, 8).map((o, k) => (
                <button key={o.to} onClick={() => run(o.to)} className={`grid w-full grid-cols-[1fr_auto_auto_auto] items-center gap-x-3 rounded-lg px-1.5 py-1 text-left text-xs tabular-nums ${target === o.to ? "bg-accent/10 ring-1 ring-accent/50" : "hover:bg-panel2"}`}>
                  <span>{k + 1}. pass → {label(engine, o.to)} <span className="text-muted">{o.dist.toFixed(0)} m</span></span>
                  <span>{o.offside ? "offside" : `${Math.round(o.p * 100)}%`}</span>
                  <span className={o.xtGain >= 0 ? "text-accent" : "text-bad"}>{sgn(o.xtGain)}</span>
                  <span>{sgn(o.value)}</span>
                </button>
              ))}
              <p className="pt-1 text-[10px] text-muted">Click an option to simulate it 400 times. Value = P(complete) × xT gain − P(lost) × xT handed over (open xT grid, Singh 2018).</p>
            </div>
          )}
        </Box>
        {sim && (
          <Box title={`Simulated: pass → ${label(engine, target)}`}>
            <div className="flex h-3 overflow-hidden rounded-full">
              {([["complete", "#4ade80"], ["loose-won", "#facc15"], ["loose-lost", "#fb923c"], ["intercepted", "#fb7185"], ["offside", "#9ca3af"]] as const).map(([k, c]) => sim.counts[k] > 0 && <div key={k} style={{ width: `${(sim.counts[k] / sim.n) * 100}%`, background: c }} title={`${k}: ${sim.counts[k]}`} />)}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1 text-xs tabular-nums">
              {Object.entries(sim.counts).filter(([, v]) => v > 0).map(([k, v]) => <span key={k} className="text-muted">{k}: <b className="text-text">{((v / sim.n) * 100).toFixed(0)}%</b></span>)}
            </div>
            <p className="mt-2 text-sm">Keeps possession in <b>{(sim.completion * 100).toFixed(0)}%</b> of {sim.n} rollouts <span className="text-muted">(90% MC interval {(sim.ci90[0] * 100).toFixed(0)}–{(sim.ci90[1] * 100).toFixed(0)}%)</span>, mean value {sim.meanValue >= 0 ? "+" : ""}{sim.meanValue.toFixed(3)} xT.</p>
            {sim.interceptors.length > 0 && <p className="mt-1 text-xs text-muted">Most likely interceptors: {sim.interceptors.map((i) => `${label(engine, i.id)} ${(i.share * 100).toFixed(0)}%`).join(", ")}</p>}
            <p className="mt-2 text-[10px] text-muted">Model estimate, not what would have happened. Each rollout samples ball speed, execution error, reaction times and top speeds (accel ≤ 7 m/s²). On held-out passes the simulator ranks outcomes with AUC 0.76 but is over-optimistic (see Scorecard).</p>
          </Box>
        )}
        {holder && observed && (
          <Box title="Observed vs alternative">
            {observed.pending ? <p className="text-xs text-muted">This is (near) the live edge: what happens next has not been played yet.</p>
              : observed.ev ? <p className="text-sm">What happened: <b className="capitalize">{observed.ev.kind.replace("-", " ")}</b>{observed.ev.to ? ` to ${label(engine, observed.ev.to)}` : ""} at {fmtClock(observed.ev.t)} <span className="text-muted">(detected from tracking)</span>.{sim && target ? ` The simulated alternative to ${label(engine, target)} keeps the ball ${(sim.completion * 100).toFixed(0)}% of the time.` : ""}</p>
                : <p className="text-xs text-muted">No pass or shot by this player was detected in the next 6 s (they carried or lost the ball).</p>}
          </Box>
        )}
      </aside>
    </div>
  );
}

// ------------------------------------------------------------------ Players
export function PlayersPanel({ engine, frame, selected, onSelect }: { engine: LiveEngine; frame: GameFrame; selected: string | null; onSelect: (id: string | null) => void }) {
  const [sort, setSort] = useState<"distance" | "topSpeed" | "sprints" | "passesDone" | "pressures" | "hsr">("distance");
  const rows = [...engine.stats.values()].filter((p) => p.team === "home" || p.team === "away").sort((a, b) => (b[sort] as number) - (a[sort] as number));
  const sel = selected ? engine.stats.get(selected) : rows[0];
  const info = engine.info;
  const bins = ["0–7", "7–14", "14–20", "20–25", ">25"];
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
      <Box title="Player intelligence (tracking-derived)">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs tabular-nums">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 font-normal">Player</th>
                {([["distance", "Dist km"], ["hsr", "HSR m"], ["sprints", "Sprints"], ["topSpeed", "Top km/h"], ["passesDone", "Passes"], ["pressures", "Pressures"]] as const).map(([k, l]) => (
                  <th key={k} className="cursor-pointer py-1 text-right font-normal hover:text-text" onClick={() => setSort(k)}>{l}{sort === k ? " ↓" : ""}</th>
                ))}
                <th className="py-1 text-right font-normal">Carries</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} onClick={() => onSelect(p.id)} className={`cursor-pointer border-t border-line/60 ${sel?.id === p.id ? "bg-accent/5" : "hover:bg-panel2"}`}>
                  <td className="py-1.5"><span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: info.teams[p.team as "home"].color }} />{label(engine, p.id)} <span className="text-muted">{p.id}</span>{info.goalkeepers?.[p.team as "home"] === p.id ? <span className="ml-1 text-muted">GK</span> : null}</td>
                  <td className="text-right">{(p.distance / 1000).toFixed(2)}</td>
                  <td className="text-right">{p.hsr.toFixed(0)}</td>
                  <td className="text-right">{p.sprints}</td>
                  <td className="text-right">{(p.topSpeed * 3.6).toFixed(1)}</td>
                  <td className="text-right">{p.passesDone}/{p.passes}</td>
                  <td className="text-right">{p.pressures}</td>
                  <td className="text-right">{p.progressiveCarries}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[10px] text-muted">HSR &gt; 19.8 km/h, sprint &gt; 25.2 km/h. Passes and pressures come from GamePlan&apos;s own event detection (F1 in the Scorecard). Descriptive measures, not ratings of quality.</p>
      </Box>
      {sel && (
        <div className="space-y-3">
          <Box title={`${label(engine, sel.id)} · positional heatmap`}>
            <TacticalPitch engine={engine} frame={frame} layers={{ heat: sel.heat }} selected={sel.id} onSelect={onSelect} />
          </Box>
          <Box title="Time in speed zones (km/h)">
            {(() => { const tot = sel.speedHist.reduce((s, v) => s + v, 0) || 1; return (
              <div className="space-y-1">
                {sel.speedHist.map((v, k) => (
                  <div key={k} className="flex items-center gap-2 text-xs"><span className="w-12 text-muted">{bins[k]}</span><span className="h-2 flex-1 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full bg-accent" style={{ width: `${(v / tot) * 100}%` }} /></span><span className="w-10 text-right tabular-nums">{((v / tot) * 100).toFixed(0)}%</span></div>
                ))}
              </div>); })()}
            <p className="mt-2 text-xs text-muted">{(sel.seconds / 60).toFixed(0)} min tracked · {sel.touches} touches · received {sel.received} passes</p>
          </Box>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ AI Analyst
export function AnalystPanel({ engine, now, models, annotations, onSeek, onSelect }: { engine: LiveEngine; now: number; models: Models; annotations: { t: number; type: string; sub: string; team: string; from: string | null }[] | null; onSeek: (t: number) => void; onSelect: (id: string | null) => void }) {
  const [q, setQ] = useState("");
  const [log, setLog] = useState<{ q: string; a: Answer; at: number; llm?: string | null }[]>([]);
  const [useLLM, setUseLLM] = useState(false);
  const submit = async (question: string) => {
    if (!question.trim()) return;
    const a = ask(question, { engine, now, pass: models.pass, xt: models.xt, annotations: annotations ?? undefined });
    const entry = { q: question, a, at: now, llm: undefined as string | null | undefined };
    setLog((l) => [...l, entry]);
    setQ("");
    if (useLLM) {
      const r = await rephraseLocal(question, a);
      setLog((l) => l.map((x) => (x === entry ? { ...x, llm: r } : x)));
    }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
      <Box title={`Tactical analyst · grounded in this feed up to ${fmtClock(now)}`}>
        <div className="max-h-[560px] space-y-4 overflow-y-auto pr-1">
          {!log.length && <p className="text-sm text-muted">Ask about the match so far. Every answer is computed by a named tool over the tracking data and links back to the moments it used. Nothing is generated that the data doesn&apos;t show.</p>}
          {log.map((x, k) => (
            <div key={k} className="space-y-2">
              <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-panel2 px-3 py-2 text-sm">{x.q}</div>
              <div className="max-w-[92%] rounded-2xl rounded-bl-sm border border-line px-3 py-2 text-sm">
                <p>{x.llm ?? x.a.text}</p>
                {x.llm && <p className="mt-1 text-[10px] text-muted">Rephrased by a local model from the tool output below.</p>}
                {x.llm === null && <p className="mt-1 text-[10px] text-muted">Local model unavailable: showing the tool output.</p>}
                {x.a.evidence.length > 0 && (
                  <ul className="mt-2 space-y-0.5 border-t border-line pt-2 text-xs">
                    {x.a.evidence.map((ev, j) => (
                      <li key={j}>
                        <button onClick={() => { if (ev.t !== undefined) onSeek(ev.t - 2); if (ev.ids?.[0]) onSelect(ev.ids[0]); }} className={`text-left ${ev.t !== undefined || ev.ids ? "text-accent2 hover:underline" : "text-muted"}`}>
                          {ev.t !== undefined ? "▸ " : "• "}{ev.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-[10px] text-muted">tool: {x.a.tool} · confidence {x.a.confidence} · asked at {fmtClock(x.at)}{x.a.caveat ? ` · ${x.a.caveat}` : ""}</p>
              </div>
            </div>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); submit(q); }} className="mt-4 flex gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Why did they lose the ball? Who is isolated? What happened at minute 20?" className="min-w-0 flex-1" />
          <button className="rounded-xl bg-accent px-4 font-semibold text-bg">Ask</button>
        </form>
        <label className="mt-2 flex items-center gap-2 text-[11px] text-muted"><input type="checkbox" checked={useLLM} onChange={(e) => setUseLLM(e.target.checked)} />Rephrase with a local LLM (Ollama on localhost:11434, optional, needs OLLAMA_ORIGINS to allow this site)</label>
      </Box>
      <Box title="Try asking">
        <div className="flex flex-col gap-1.5">
          {SUGGESTIONS.map((s) => <button key={s} onClick={() => submit(s)} className="rounded-xl border border-line px-3 py-2 text-left text-xs hover:border-accent">{s}</button>)}
        </div>
      </Box>
    </div>
  );
}

// ------------------------------------------------------------------ Scorecard
type SC = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export function Scorecard() {
  const [sc, setSc] = useState<SC | null>(null);
  useEffect(() => { fetch("/data/touchline/scorecard.json").then((r) => r.json()).then(setSc).catch(() => setSc({})); }, []);
  if (!sc) return <p className="text-sm text-muted">Loading results…</p>;
  if (!sc.forecast) return <p className="text-sm text-muted">No results file. Run the pipeline (see README).</p>;
  const fc = sc.forecast, ps = sc.pass, le = sc.live, cv = sc.cv;
  const order = ["CP", "CV", "KF", "DCV", "MLP-K", "GRU-K", "TRF-K"];
  const best = Math.min(...order.map((k) => fc.models[k]?.players.fde3 ?? 99));
  return (
    <div className="space-y-4">
      <Box title="What was measured, on what">
        <p className="text-sm text-muted">{sc.summary}</p>
        <div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
          {sc.datasets.map((d: SC) => <div key={d.name} className="rounded-xl border border-line p-3"><b className="text-text">{d.name}</b><p className="mt-1 text-muted">{d.use}</p><p className="mt-1 text-muted">{d.license}</p></div>)}
        </div>
      </Box>
      <div className="grid gap-4 lg:grid-cols-2">
        <Box title="Trajectory forecasting · held-out match (metres)">
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted"><th className="text-left font-normal">Model</th><th className="text-right font-normal">ADE 3s</th><th className="text-right font-normal">FDE 1s</th><th className="text-right font-normal">FDE 3s</th><th className="text-right font-normal">FDE 5s</th><th className="text-right font-normal">minFDE₆ 3s</th><th className="text-right font-normal">Ball FDE 3s</th></tr></thead>
            <tbody>
              {order.filter((k) => fc.models[k]).map((k) => { const m = fc.models[k]; return (
                <tr key={k} className={`border-t border-line/60 ${m.players.fde3 === best ? "text-accent" : ""}`}>
                  <td className="py-1">{k}{k === "MLP-K" ? " (deployed)" : ""}</td><td className="text-right">{m.players.ade3.toFixed(2)}</td><td className="text-right">{m.players.fde1.toFixed(2)}</td><td className="text-right">{m.players.fde3.toFixed(2)}</td><td className="text-right">{m.players.fde5.toFixed(2)}</td><td className="text-right">{m.players.minfde3?.toFixed(2) ?? "–"}</td><td className="text-right">{m.ball?.fde3?.toFixed(1) ?? "–"}</td>
                </tr>); })}
            </tbody>
          </table>
          <p className="mt-2 text-[11px] text-muted">{fc.models["MLP-K"].players.n.toLocaleString()} player samples. Train: Metrica games 1 + 3; validation: last 15% of each half of game 3; test: game 2, held out. CP constant position, CV constant velocity, KF Kalman filter, DCV damped CV. K = 6 modes. The multi-agent transformer underperformed the simpler models here: a negative result we report as is.</p>
          <p className="mt-2 text-[11px] text-muted">Calibration of the deployed model&apos;s confidence circles on the test match: 90% circles contain {fmtPct(fc.models["MLP-K"].coverage.players["0.9"]["3"])} of player positions at 3 s, 50% circles contain {fmtPct(fc.models["MLP-K"].coverage.players["0.5"]["3"])}. In-browser inference: {le.forecast_js_ms_per_frame} ms per frame (all 23 agents).</p>
        </Box>
        <Box title="Pass completion model · held-out match">
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted"><th className="text-left font-normal">Model</th><th className="text-right font-normal">AUC</th><th className="text-right font-normal">Brier</th><th className="text-right font-normal">Log loss</th><th className="text-right font-normal">ECE</th></tr></thead>
            <tbody>{(Object.entries(ps.models) as [string, SC][]).map(([k, m]) => <tr key={k} className="border-t border-line/60"><td className="py-1">{k}</td><td className="text-right">{m.auc.toFixed(3)}</td><td className="text-right">{m.brier.toFixed(3)}</td><td className="text-right">{m.logloss.toFixed(3)}</td><td className="text-right">{m.ece.toFixed(3)}</td></tr>)}</tbody>
          </table>
          <p className="mt-2 text-[11px] text-muted">Train {ps.train_n.toLocaleString()} / test {ps.test_n.toLocaleString()} real passes ({fmtPct(ps.test_rate)} completed). Intended receiver estimated from the ball&apos;s initial direction (matches the annotated receiver {fmtPct(ps.target_estimation_accuracy)} of the time). Counterfactual simulator on the same held-out passes: AUC {le.pass_outcome.simulator.auc}, Brier {le.pass_outcome.simulator.brier}, mean prediction {fmtPct(le.pass_outcome.simulator.mean_pred)} vs observed {fmtPct(le.pass_outcome.completion_rate)} (over-optimistic).</p>
        </Box>
        <Box title="Live engine · event detection vs annotations (held-out match)">
          <table className="w-full text-xs tabular-nums">
            <thead><tr className="text-muted"><th className="text-left font-normal">Event</th><th className="text-right font-normal">Labels</th><th className="text-right font-normal">Detected</th><th className="text-right font-normal">Precision</th><th className="text-right font-normal">Recall</th><th className="text-right font-normal">F1</th></tr></thead>
            <tbody>{([["Completed pass (same passer)", le.detection.passes_completed], ["Shot", le.detection.shots], ["Possession change", le.detection.possession_changes]] as [string, SC][]).map(([l, m]) => <tr key={l} className="border-t border-line/60"><td className="py-1">{l}</td><td className="text-right">{m.gt}</td><td className="text-right">{m.detected}</td><td className="text-right">{m.precision.toFixed(2)}</td><td className="text-right">{m.recall.toFixed(2)}</td><td className="text-right">{m.f1.toFixed(2)}</td></tr>)}</tbody>
          </table>
          <p className="mt-2 text-[11px] text-muted">{le.detection.note} Possession team accuracy at annotated on-ball events: {fmtPct(le.possession_accuracy.accuracy)} (n = {le.possession_accuracy.n}). Completed passes go to space the passing team controlled (pitch control &gt; 0.5) {fmtPct(le.pitch_control.share_above_half)} of the time.</p>
        </Box>
        <Box title="System performance (measured)">
          <ul className="space-y-1 text-xs text-muted">
            <li>Engine ingest: <b className="text-text">{le.throughput.ingest_ms_mean} ms</b> mean, {le.throughput.ingest_ms_p99} ms p99 per frame, ≈{le.throughput.frames_per_s.toLocaleString()} frames/s replaying a full match in Node.</li>
            <li>Pitch control 32×21: <b className="text-text">{le.pitch_control.ms_p50} ms</b> median, {le.pitch_control.ms_p95} ms p95.</li>
            <li>Forecast, 23 agents × 6 modes × 5 s: <b className="text-text">{le.forecast_js_ms_per_frame} ms</b> in JavaScript; {fc.models["MLP-K"].latency_ms_per_frame_cpu_torch} ms in PyTorch CPU.</li>
            {cv && <li>GPU live server ({cv.weights}, {cv.tiles}×{cv.tiles} tiles + ByteTrack, {cv.hardware}): <b className="text-text">{cv.fps} fps</b>, {cv.latency_ms_p50} ms median per 1080p frame. On handheld fan footage it finds {cv.mean_detections_on_grass} players on the grass per frame but holds only {cv.mean_players_on_grass} confirmed tracks: a weak result that shows the limit of a generic detector on distant players.</li>}
            <li>Training hardware: {sc.hardware}.</li>
          </ul>
        </Box>
      </div>
      <Box title="Known limitations">
        <ul className="grid gap-x-6 gap-y-1 text-xs text-muted sm:grid-cols-2">{sc.limitations.map((l: string) => <li key={l}>• {l}</li>)}</ul>
      </Box>
      <Box title="Reproduce">
        <pre className="overflow-x-auto rounded-lg bg-bg p-3 text-[11px] text-muted">{sc.reproduce.join("\n")}</pre>
      </Box>
    </div>
  );
}
const sgn = (v: number) => { const r = Math.round(v * 1000) / 1000; return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(3)}`; };
const fmtPct = (v: number) => `${Math.round(v * 100)}%`;
