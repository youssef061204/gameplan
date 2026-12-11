"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Summary } from "@/lib/types";
import {
  SB_EVENTS, SB_LINEUPS, applyNicknames, type Ev, type MatchMeta, parseEvents, ballTrack, ballAt, eventIndexAt, isGoal, xgOf,
  teamFeatures, classifyStyle, describe, fmtClock,
} from "@/lib/replay";
import { Pitch } from "./Pitch";

const HOME = "var(--accent)";
const AWAY = "var(--accent2)";
const SPEEDS = [1, 4, 8, 16, 32];
const FEATURED: [string, string][] = [
  ["Barcelona", "Real Madrid"], ["Real Madrid", "Barcelona"], ["Manchester City", "Leicester City"],
  ["Juventus", "Napoli"], ["Arsenal", "Tottenham Hotspur"], ["Paris Saint-Germain", "Lyon"], ["Atlético Madrid", "Barcelona"],
];

type Loaded = ReturnType<typeof parseEvents> & { meta: MatchMeta; track: ReturnType<typeof ballTrack> };

export function MatchReplay({ s, initialMatch, initialMinute }: { s: Summary; initialMatch?: number; initialMinute?: number }) {
  const [matches, setMatches] = useState<MatchMeta[]>([]);
  const [matchId, setMatchId] = useState<number | null>(initialMatch ?? null);
  const [data, setData] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<string>("Loading match list…");
  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(8);
  const [comp, setComp] = useState("All");
  const [q, setQ] = useState("");
  const [paste, setPaste] = useState("");
  const [layers, setLayers] = useState({ players: true, trail: true, heat: false });
  const clockRef = useRef(0);
  const last = useRef<number | null>(null);

  useEffect(() => {
    fetch("/data/matches.json").then((r) => r.json()).then((m: MatchMeta[]) => {
      setMatches(m);
      if (initialMatch == null) {
        const f = m.find((x) => x.home === FEATURED[0][0] && x.away === FEATURED[0][1]) ?? m[0];
        setMatchId(f.id);
      }
    }).catch(() => setStatus("Could not load match list"));
  }, [initialMatch]);

  const featured = useMemo(() => FEATURED.map(([h, a]) => matches.find((m) => m.home === h && m.away === a)).filter(Boolean) as MatchMeta[], [matches]);

  // load events
  useEffect(() => {
    if (matchId == null || !matches.length) return;
    const meta = matches.find((m) => m.id === matchId);
    if (!meta) { setStatus("Match not found in the database"); return; }
    let live = true;
    setData(null); setPlaying(false); setClock(0); clockRef.current = 0;
    setStatus(`Streaming ${meta.home} vs ${meta.away} event data from StatsBomb…`);
    Promise.all([
      fetch(SB_EVENTS(matchId)).then((r) => r.json()),
      fetch(SB_LINEUPS(matchId)).then((r) => r.json()).catch(() => []),
    ]).then(([raw, lu]) => {
      if (!live) return;
      const parsed = parseEvents(applyNicknames(raw, lu), meta);
      setData({ ...parsed, meta, track: ballTrack(parsed.events) });
      setStatus("");
      if (initialMinute && matchId === initialMatch) {
        const e = parsed.events.find((x) => x.minute >= initialMinute);
        if (e) { clockRef.current = e.t; setClock(e.t); }
      }
      setPlaying(true);
      const url = new URL(window.location.href);
      url.searchParams.set("match", String(matchId));
      url.searchParams.delete("mode");
      window.history.replaceState(null, "", url.toString());
    }).catch(() => live && setStatus("Couldn't reach StatsBomb's data server. Check your connection and try again."));
    return () => { live = false; };
  }, [matchId, matches]);

  // animation loop
  useEffect(() => {
    if (!playing || !data) { last.current = null; return; }
    let raf = 0;
    const step = (now: number) => {
      if (last.current != null) {
        const dt = (now - last.current) / 1000;
        clockRef.current = Math.min(clockRef.current + dt * speed, data.duration);
        setClock(clockRef.current);
        if (clockRef.current >= data.duration) { setPlaying(false); return; }
      }
      last.current = now;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, data]);

  const seek = useCallback((t: number) => { clockRef.current = t; setClock(t); }, []);

  // derived (throttled to ~every 6 game-seconds)
  const dClock = Math.floor(clock / 6) * 6;
  const derived = useMemo(() => {
    if (!data) return null;
    const { events, meta } = data;
    const idx = eventIndexAt(events, dClock);
    const past = events.slice(0, idx + 1);
    const minutes = Math.max(dClock / 60, 1);
    const recent = past.filter((e) => e.t >= dClock - 900);
    const recentMin = Math.max(Math.min(dClock, 900) / 60, 1);
    const fH = teamFeatures(past, meta.hid, minutes), fA = teamFeatures(past, meta.aid, minutes);
    const rH = teamFeatures(recent, meta.hid, recentMin), rA = teamFeatures(recent, meta.aid, recentMin);
    const enough = dClock > 300;
    const cH = enough ? classifyStyle(s.style_model, rH) : null;
    const cA = enough ? classifyStyle(s.style_model, rA) : null;
    const fullH = enough ? classifyStyle(s.style_model, fH) : null;
    const fullA = enough ? classifyStyle(s.style_model, fA) : null;
    // coach notes
    const notes: { text: string; side: "home" | "away" | "tip" }[] = [];
    const nm = (h: boolean) => (h ? meta.home : meta.away);
    ([[true, rH, fH, cH, fullH], [false, rA, fA, cA, fullA]] as const).forEach(([h, r, f, c, fc]) => {
      const side = h ? "home" : "away";
      if (c && fc && c.style !== fc.style && dClock > 1200) notes.push({ side, text: `${nm(h)} have shifted to ${s.styles[c.style].name} in the last 15 minutes (match average: ${s.styles[fc.style].name}).` });
      if (dClock > 1200 && r.press_height - f.press_height > 5) notes.push({ side, text: `${nm(h)} are pressing higher than earlier in the game. Expect more turnovers in the final third.` });
      if (dClock > 1200 && f.press_height - r.press_height > 5) notes.push({ side, text: `${nm(h)} have dropped deeper and stopped pressing high, which could be fatigue or protecting a lead.` });
      if (r.possession > 0.62 && dClock > 600) notes.push({ side, text: `${nm(h)} are dominating the ball: ${(r.possession * 100).toFixed(0)}% of passes in the last 15 minutes.` });
      if (r.shots - (h ? rA : rH).shots >= 3) notes.push({ side, text: `${nm(h)} are on top: ${r.shots} shots to ${(h ? rA : rH).shots} in the last 15 minutes.` });
    });
    [[cA, meta.home], [cH, meta.away]].forEach(([c, team]) => {
      const cc = c as ReturnType<typeof classifyStyle> | null;
      if (!cc) return;
      const best = s.counters[cc.style]?.ranking[0];
      if (best && best.adj_pts > 0) notes.push({ side: "tip", text: `Tip for ${team}: against ${s.styles[cc.style].name}, ${s.styles[best.style].name} has historically earned +${best.adj_pts.toFixed(2)} pts/match.` });
    });
    // xG race and momentum
    const race = { h: [[0, 0]] as [number, number][], a: [[0, 0]] as [number, number][] };
    let xh = 0, xa = 0;
    const goals: { t: number; home: boolean; name: string }[] = [];
    let gh = 0, ga = 0;
    for (const e of events) {
      if (e.type === "Shot") {
        if (e.home) { xh += xgOf(e); race.h.push([e.t, xh]); } else { xa += xgOf(e); race.a.push([e.t, xa]); }
      }
      if (isGoal(e)) {
        const scorerHome = e.type === "Own Goal For" ? e.home : e.home;
        goals.push({ t: e.t, home: scorerHome, name: e.player?.name ?? "Own goal" });
      }
    }
    goals.forEach((g) => { if (g.t <= clock) { if (g.home) gh++; else ga++; } });
    const bin = 300;
    const nb = Math.ceil(data.duration / bin);
    const mom = Array.from({ length: nb }, () => 0);
    for (const e of events) {
      const b = Math.floor(e.t / bin);
      let v = 0;
      if (e.type === "Shot") v = 0.3 + xgOf(e) * 3;
      else if (e.type === "Pass" && e.loc && e.loc[0] >= 80 && !e.raw.pass.outcome) v = 0.04;
      else if (e.type === "Carry" && e.raw.carry?.end_location?.[0] >= 102) v = 0.08;
      mom[b] += e.home ? v : -v;
    }
    // key moments
    const moments = events.filter((e) => isGoal(e) || (e.type === "Shot" && xgOf(e) >= 0.2) || e.type === "Substitution" || e.type === "Tactical Shift" ||
      (e.type === "Foul Committed" && e.raw.foul_committed?.card) || (e.type === "Bad Behaviour" && e.raw.bad_behaviour?.card));
    return { idx, fH, fA, rH, rA, cH, cA, notes: notes.slice(0, 5), race, goals, mom, bin, moments };
  }, [data, dClock, clock, s]);

  // live score uses exact clock
  const score = useMemo(() => {
    if (!derived) return [0, 0];
    let h = 0, a = 0;
    derived.goals.forEach((g) => { if (g.t <= clock) { if (g.home) h++; else a++; } });
    return [h, a];
  }, [derived, clock]);

  const idx = data ? eventIndexAt(data.events, clock) : -1;
  const cur = data && idx >= 0 ? data.events[idx] : null;

  // players' last-known positions (global frame)
  const players = useMemo(() => {
    if (!data || !layers.players) return [];
    const seen = new Map<number, { x: number; y: number; t: number; home: boolean; name: string; num?: number }>();
    const nums = new Map<number, number>();
    Object.values(data.lineups).forEach((l) => l.players.forEach((p) => nums.set(p.id, p.num)));
    for (let i = idx; i >= 0 && data.events[i].t > clock - 150; i--) {
      const e = data.events[i];
      if (!e.player || !e.g || seen.has(e.player.id)) continue;
      seen.set(e.player.id, { x: e.g[0], y: e.g[1], t: e.t, home: e.home, name: e.player.name, num: nums.get(e.player.id) });
    }
    return [...seen.values()];
  }, [data, idx, clock, layers.players]);

  const trail = useMemo(() => {
    if (!data || !layers.trail) return [];
    const out: Ev[] = [];
    for (let i = idx; i >= 0 && out.length < 8 && data.events[i].t > clock - 25; i--) {
      const e = data.events[i];
      if ((e.type === "Pass" || e.type === "Carry" || e.type === "Shot") && e.g && e.gEnd) out.push(e);
    }
    return out;
  }, [data, idx, clock, layers.trail]);

  const heat = useMemo(() => {
    if (!data || !layers.heat) return null;
    const g = { h: new Array(96).fill(0), a: new Array(96).fill(0) };
    for (let i = Math.max(0, eventIndexAt(data.events, dClock)); i >= 0 && data.events[i].t > dClock - 600; i--) {
      const e = data.events[i];
      if (!e.g || !["Pass", "Carry", "Ball Receipt*", "Shot", "Dribble"].includes(e.type)) continue;
      const b = Math.min(7, Math.floor(e.g[1] / 10)) * 12 + Math.min(11, Math.floor(e.g[0] / 10));
      (e.home ? g.h : g.a)[b]++;
    }
    return g;
  }, [data, dClock, layers.heat]);

  const feed = useMemo(() => {
    if (!data) return [];
    const out: { e: Ev; d: NonNullable<ReturnType<typeof describe>> }[] = [];
    for (let i = idx; i >= 0 && out.length < 9; i--) {
      const d = describe(data.events[i]);
      if (d) out.push({ e: data.events[i], d });
    }
    return out;
  }, [data, idx]);

  const ball = data ? ballAt(data.track, clock) : { x: 60, y: 40 };
  const list = useMemo(() => {
    const l = matches.filter((m) => (comp === "All" || m.comp === comp) && (!q || `${m.home} ${m.away}`.toLowerCase().includes(q.toLowerCase()))).slice(0, 200);
    const cur = matches.find((m) => m.id === matchId);
    return cur && !l.includes(cur) ? [cur, ...l] : l;
  }, [matches, comp, q, matchId]);
  const comps = useMemo(() => ["All", ...new Set(matches.map((m) => m.comp))], [matches]);

  const loadPasted = () => {
    const m = paste.match(/(\d{5,8})/);
    if (m) setMatchId(Number(m[1]));
  };

  const meta = data?.meta;
  const shownMeta = meta ?? matches.find((m) => m.id === matchId);

  return (
    <div className="space-y-5">
      {/* Picker */}
      <div className="rounded-2xl border border-line bg-panel p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-widest text-muted">Sample games</span>
          {featured.map((m) => (
            <button key={m.id} onClick={() => setMatchId(m.id)}
              className={`rounded-full border px-3 py-1 text-xs transition ${matchId === m.id ? "border-accent bg-accent text-bg font-semibold" : "border-line text-muted hover:text-text"}`}>
              {m.home} {m.hs}-{m.as} {m.away}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[10rem_1fr_1fr]">
          <select value={comp} onChange={(e) => setComp(e.target.value)} className="text-sm" aria-label="Competition">
            {comps.map((c) => <option key={c}>{c}</option>)}
          </select>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search team…" className="text-sm" aria-label="Search matches" />
            <select value={matchId ?? ""} onChange={(e) => setMatchId(Number(e.target.value))} className="min-w-0 text-sm" aria-label="Match">
              {list.map((m) => <option key={m.id} value={m.id}>{m.date} · {m.home} {m.hs}-{m.as} {m.away}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <input value={paste} onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => e.key === "Enter" && loadPasted()} placeholder="…or paste a StatsBomb match ID / link" className="min-w-0 flex-1 text-sm" aria-label="Match link" />
            <button onClick={loadPasted} className="rounded-lg border border-line px-3 text-sm hover:border-accent">Load</button>
          </div>
        </div>
      </div>

      {/* Scoreboard */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-4">
        <div className="min-w-0">
          <Link href={shownMeta ? `/teams/${shownMeta.hid}` : "#"} className="font-display block truncate text-lg font-bold sm:text-2xl" style={{ color: HOME }}>{shownMeta?.home ?? "…"}</Link>
          {derived?.cH ? <StyleTag s={s} id={derived.cH.style} p={derived.cH.probs[derived.cH.style]} /> : <span className="text-xs text-muted">reading their style…</span>}
        </div>
        <div className="text-center">
          <div className="font-display text-4xl font-bold tabular-nums sm:text-5xl">{score[0]}<span className="mx-2 text-muted">–</span>{score[1]}</div>
          <div className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-panel2 px-2.5 py-0.5 text-xs tabular-nums">
            {playing && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-bad" />}
            {cur ? `${fmtClock(cur)} · ${cur.period === 1 ? "1st half" : cur.period === 2 ? "2nd half" : "ET"}` : "Kick-off"}
          </div>
        </div>
        <div className="min-w-0 text-right">
          <Link href={shownMeta ? `/teams/${shownMeta.aid}` : "#"} className="font-display block truncate text-lg font-bold sm:text-2xl" style={{ color: AWAY }}>{shownMeta?.away ?? "…"}</Link>
          {derived?.cA ? <div className="flex justify-end"><StyleTag s={s} id={derived.cA.style} p={derived.cA.probs[derived.cA.style]} /></div> : <span className="text-xs text-muted">reading their style…</span>}
        </div>
      </div>

      {status && <div className="grid h-72 place-items-center rounded-2xl border border-line bg-panel text-sm text-muted"><span className="flex items-center gap-2"><span className="h-2 w-2 animate-pulse rounded-full bg-accent" />{status}</span></div>}

      {data && derived && (
        <>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_21rem]">
            {/* Pitch + controls */}
            <div className="min-w-0">
              <div className="relative overflow-hidden rounded-2xl border border-line">
                <Pitch>
                  {heat && (
                    <g>
                      {heat.h.map((v, i) => v > 0 && <rect key={`h${i}`} x={(i % 12) * 10} y={Math.floor(i / 12) * 10} width={10} height={10} fill="rgba(198,244,50,1)" opacity={Math.min(v / 12, 0.55)} />)}
                      {heat.a.map((v, i) => v > 0 && <rect key={`a${i}`} x={(i % 12) * 10} y={Math.floor(i / 12) * 10} width={10} height={10} fill="rgba(34,211,238,1)" opacity={Math.min(v / 12, 0.55)} />)}
                    </g>
                  )}
                  {trail.map((e, k) => (
                    <line key={`${e.i}`} x1={e.g![0]} y1={e.g![1]} x2={e.gEnd![0]} y2={e.gEnd![1]} stroke={e.home ? HOME : AWAY}
                      strokeWidth={e.type === "Shot" ? 0.8 : 0.45} strokeDasharray={e.type === "Carry" ? "1 1" : undefined} opacity={Math.max(0.12, 0.8 - k * 0.1)} strokeLinecap="round" />
                  ))}
                  {players.map((p) => {
                    const age = clock - p.t;
                    return (
                      <g key={`${p.name}`} opacity={Math.max(0.25, 1 - age / 150)} style={{ transition: "transform .4s ease-out" }} transform={`translate(${p.x} ${p.y})`}>
                        <circle r={2.1} fill={p.home ? HOME : AWAY} stroke="var(--bg)" strokeWidth={0.4} />
                        <text y={0.8} textAnchor="middle" fontSize={2.1} fontWeight={800} fill="var(--bg)">{p.num ?? ""}</text>
                      </g>
                    );
                  })}
                  {cur?.g && (
                    <g transform={`translate(${cur.g[0]} ${cur.g[1]})`}>
                      <circle r={4} fill="none" stroke={cur.home ? HOME : AWAY} strokeWidth={0.3} opacity={0.6}>
                        <animate attributeName="r" from="1.5" to="6" dur="1s" repeatCount="indefinite" />
                        <animate attributeName="opacity" from="0.8" to="0" dur="1s" repeatCount="indefinite" />
                      </circle>
                    </g>
                  )}
                  <circle cx={ball.x} cy={ball.y} r={1.2} fill="#fff" stroke="#000" strokeWidth={0.25} style={{ filter: "drop-shadow(0 0 1.5px rgba(255,255,255,.9))" }} />
                  {cur?.player && cur.g && (
                    <text x={Math.min(Math.max(cur.g[0], 10), 110)} y={Math.max(cur.g[1] - 4, 4)} textAnchor="middle" fontSize={2.6} fontWeight={700} fill="var(--text)" style={{ paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 0.8 }}>
                      {cur.player.name.split(" ").slice(-1)[0]} · {cur.type.replace("*", "")}
                    </text>
                  )}
                </Pitch>
                <div className="pointer-events-none absolute left-3 top-2 text-[10px] font-semibold uppercase tracking-widest" style={{ color: HOME }}>{meta?.home} →</div>
                <div className="pointer-events-none absolute right-3 top-2 text-[10px] font-semibold uppercase tracking-widest" style={{ color: AWAY }}>← {meta?.away}</div>
              </div>

              <div className="mt-3 rounded-2xl border border-line bg-panel p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => { if (clock >= data.duration) seek(0); setPlaying(!playing); }} className="grid h-10 w-10 place-items-center rounded-full bg-accent text-bg" aria-label={playing ? "Pause" : "Play"}>
                    {playing ? <svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="1" width="3.5" height="12" fill="currentColor" /><rect x="8.5" y="1" width="3.5" height="12" fill="currentColor" /></svg>
                      : <svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 1l10 6-10 6z" fill="currentColor" /></svg>}
                  </button>
                  <div className="flex rounded-lg border border-line p-0.5">
                    {SPEEDS.map((v) => (
                      <button key={v} onClick={() => setSpeed(v)} className={`rounded-md px-2 py-1 text-xs tabular-nums ${speed === v ? "bg-panel2 text-text font-semibold" : "text-muted"}`}>{v}×</button>
                    ))}
                  </div>
                  <button onClick={() => seek(Math.max(0, clock - 60))} className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-text">−1′</button>
                  <button onClick={() => seek(Math.min(data.duration, clock + 60))} className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-text">+1′</button>
                  <button onClick={() => seek(data.halfEnd + 20)} className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-text">2nd half</button>
                  <div className="ml-auto flex gap-1">
                    {(["players", "trail", "heat"] as const).map((k) => (
                      <button key={k} onClick={() => setLayers({ ...layers, [k]: !layers[k] })}
                        className={`rounded-md border px-2 py-1 text-[11px] capitalize ${layers[k] ? "border-accent text-text" : "border-line text-muted"}`}>{k === "heat" ? "Heat (10′)" : k}</button>
                    ))}
                  </div>
                </div>
                <div className="relative mt-3">
                  <input type="range" min={0} max={data.duration} step={1} value={clock} onChange={(e) => seek(Number(e.target.value))} className="w-full accent-[color:var(--accent)] !p-0 !border-0 !bg-transparent" aria-label="Match timeline" />
                  <div className="pointer-events-none relative h-3">
                    {derived.goals.map((g, i) => (
                      <span key={i} title={g.name} className="absolute top-0 -translate-x-1/2 text-[10px]" style={{ left: `${(g.t / data.duration) * 100}%`, color: g.home ? HOME : AWAY }}>⚽</span>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Live panel */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-line bg-panel p-4">
                <div className="mb-3 text-[11px] font-semibold uppercase tracking-widest text-muted">Live stats</div>
                {([
                  ["Possession", derived.fH.possession * 100, derived.fA.possession * 100, (v: number) => `${v.toFixed(0)}%`],
                  ["Shots", derived.fH.shots, derived.fA.shots, (v: number) => v.toFixed(0)],
                  ["xG", derived.fH.xg, derived.fA.xg, (v: number) => v.toFixed(2)],
                  ["Passes", derived.fH.passes, derived.fA.passes, (v: number) => v.toFixed(0)],
                  ["Field tilt", derived.fH.field_tilt * 100, derived.fA.field_tilt * 100, (v: number) => `${v.toFixed(0)}%`],
                  ["PPDA (lower = more pressing)", derived.fH.ppda, derived.fA.ppda, (v: number) => v.toFixed(1)],
                ] as [string, number, number, (v: number) => string][]).map(([l, h, a, f]) => (
                  <div key={l} className="mb-2.5">
                    <div className="flex justify-between text-xs"><b className="tabular-nums" style={{ color: HOME }}>{f(h)}</b><span className="text-muted">{l}</span><b className="tabular-nums" style={{ color: AWAY }}>{f(a)}</b></div>
                    <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-panel2">
                      <div style={{ width: `${(h / (h + a || 1)) * 100}%`, background: HOME }} />
                      <div style={{ flex: 1, background: AWAY, opacity: h + a ? 1 : 0 }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="rounded-2xl border border-line bg-panel p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-widest text-muted">AI coach notes</span>
                  <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">LIVE</span>
                </div>
                {derived.notes.length ? (
                  <ul className="space-y-2.5">
                    {derived.notes.map((n, i) => (
                      <li key={i} className="flex gap-2 text-sm">
                        <span className="mt-1.5 h-2 w-2 flex-none rounded-full" style={{ background: n.side === "home" ? HOME : n.side === "away" ? AWAY : "var(--text)" }} />
                        <span>{n.text}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted">Notes appear once there&apos;s enough play to read the teams (about 5 minutes).</p>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">xG race</div>
              <XgRace race={derived.race} goals={derived.goals} duration={data.duration} clock={clock} />
            </div>
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">Momentum (5-minute windows)</div>
              <Momentum mom={derived.mom} bin={derived.bin} clock={clock} duration={data.duration} />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="mb-3 text-[11px] font-semibold uppercase tracking-widest text-muted">Live commentary</div>
              <ul className="space-y-2">
                {feed.map(({ e, d }, i) => (
                  <li key={e.i} className={`flex gap-3 text-sm ${i === 0 ? "rise" : ""}`} style={{ opacity: 1 - i * 0.08 }}>
                    <span className="w-11 flex-none text-right text-xs tabular-nums text-muted">{fmtClock(e)}</span>
                    <span className={d.kind === "goal" ? "font-bold text-accent" : d.kind === "card" ? "text-[#fbbf24]" : ""}>
                      <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: e.home ? HOME : AWAY }} />{d.text}
                    </span>
                  </li>
                ))}
                {!feed.length && <li className="text-sm text-muted">Waiting for kick-off…</li>}
              </ul>
            </div>
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="mb-3 text-[11px] font-semibold uppercase tracking-widest text-muted">Key moments: click to jump</div>
              <ul className="max-h-72 space-y-1 overflow-y-auto pr-1">
                {derived.moments.map((e) => {
                  const d = describe(e);
                  return (
                    <li key={e.i}>
                      <button onClick={() => seek(Math.max(0, e.t - 8))} className={`flex w-full gap-3 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-panel2 ${e.t <= clock ? "" : "opacity-50"}`}>
                        <span className="w-11 flex-none text-right text-xs tabular-nums text-muted">{fmtClock(e)}</span>
                        <span className={isGoal(e) ? "font-semibold text-accent" : ""}><span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: e.home ? HOME : AWAY }} />{d?.text ?? e.type}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
          <p className="text-xs text-muted">
            Positions are reconstructed from event data: each dot is a player&apos;s last on-ball action, so it&apos;s not continuous tracking. Styles are classified live from the last 15 minutes using the same model as the rest of GamePlan. Events streamed from StatsBomb Open Data.
          </p>
        </>
      )}
    </div>
  );
}

function StyleTag({ s, id, p }: { s: Summary; id: number; p: number }) {
  const st = s.styles[id];
  return (
    <span className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-line bg-panel2 px-2 py-0.5 text-[11px]" title="Live style classification (last 15 minutes)">
      <span className="h-2 w-2 rounded-full" style={{ background: st.color }} />{st.name}<span className="text-muted">{(p * 100).toFixed(0)}%</span>
    </span>
  );
}

function XgRace({ race, goals, duration, clock }: { race: { h: [number, number][]; a: [number, number][] }; goals: { t: number; home: boolean }[]; duration: number; clock: number }) {
  const W = 600, H = 180, P = 24;
  const maxY = Math.max(1, race.h[race.h.length - 1][1], race.a[race.a.length - 1][1]) * 1.1;
  const sx = (t: number) => P + (t / duration) * (W - 2 * P);
  const sy = (v: number) => H - P - (v / maxY) * (H - 2 * P);
  const path = (pts: [number, number][]) => {
    let d = `M${sx(0)},${sy(0)}`;
    let lastV = 0;
    for (const [t, v] of pts) {
      if (t > clock) break;
      d += ` L${sx(t)},${sy(lastV)} L${sx(t)},${sy(v)}`;
      lastV = v;
    }
    return d + ` L${sx(Math.min(clock, duration))},${sy(lastV)}`;
  };
  const cur = (pts: [number, number][]) => pts.filter(([t]) => t <= clock).slice(-1)[0]?.[1] ?? 0;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Cumulative expected goals">
      {[45, 90].map((m) => <line key={m} x1={sx(m * 60)} x2={sx(m * 60)} y1={P} y2={H - P} stroke="var(--grid)" strokeDasharray="3 3" />)}
      <line x1={P} x2={W - P} y1={H - P} y2={H - P} stroke="var(--grid)" />
      <path d={path(race.h)} fill="none" stroke={HOME} strokeWidth={2.5} />
      <path d={path(race.a)} fill="none" stroke={AWAY} strokeWidth={2.5} />
      {goals.filter((g) => g.t <= clock).map((g, i) => (
        <circle key={i} cx={sx(g.t)} cy={H - P} r={5} fill={g.home ? HOME : AWAY} stroke="var(--bg)" strokeWidth={2} />
      ))}
      <line x1={sx(clock)} x2={sx(clock)} y1={P} y2={H - P} stroke="var(--text)" strokeOpacity={0.3} />
      <text x={W - P - 50} y={P - 6} textAnchor="end" fontSize={12} fill={HOME} fontWeight={700}>{cur(race.h).toFixed(2)}</text>
      <text x={W - P} y={P - 6} textAnchor="end" fontSize={12} fill={AWAY} fontWeight={700}>{cur(race.a).toFixed(2)}</text>
      <text x={P} y={H - 6} fontSize={10} fill="var(--muted)">0′</text>
      <text x={sx(2700)} y={H - 6} fontSize={10} fill="var(--muted)" textAnchor="middle">HT</text>
      <text x={W - P} y={H - 6} fontSize={10} fill="var(--muted)" textAnchor="end">FT</text>
    </svg>
  );
}

function Momentum({ mom, bin, clock, duration }: { mom: number[]; bin: number; clock: number; duration: number }) {
  const W = 600, H = 180, mid = H / 2;
  const max = Math.max(...mom.map(Math.abs), 0.5);
  const bw = (W - 20) / Math.ceil(duration / bin);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Match momentum">
      <line x1={10} x2={W - 10} y1={mid} y2={mid} stroke="var(--grid)" />
      {mom.map((v, i) => {
        if (i * bin > clock) return null;
        const h = (Math.abs(v) / max) * (mid - 12);
        return <rect key={i} x={10 + i * bw + 1} y={v >= 0 ? mid - h : mid} width={bw - 2} height={h} rx={2} fill={v >= 0 ? HOME : AWAY} opacity={0.85} />;
      })}
      <text x={12} y={14} fontSize={10} fill={HOME}>▲ home pressure</text>
      <text x={12} y={H - 4} fontSize={10} fill={AWAY}>▼ away pressure</text>
    </svg>
  );
}
