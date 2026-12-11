"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Summary, TeamDetail } from "@/lib/types";
import { buildPlan, expPts, scoutingBrief, styleProbs } from "@/lib/model";
import { Radar } from "./Radar";
import { Pitch } from "./Pitch";
import { PatternLayer } from "./PitchLayers";
import { MatchBoard } from "./MatchBoard";

const VENUES = [
  { label: "Home", v: 1 },
  { label: "Neutral", v: 0.5 },
  { label: "Away", v: 0 },
];

function WDL({ p, tall = false }: { p: number[]; tall?: boolean }) {
  return (
    <div className={`flex w-full overflow-hidden rounded-full ${tall ? "h-4" : "h-2.5"}`}>
      <div className="bg-accent" style={{ width: `${p[2] * 100}%` }} />
      <div className="bg-[color:var(--muted)]/60" style={{ width: `${p[1] * 100}%` }} />
      <div className="bg-bad" style={{ width: `${p[0] * 100}%` }} />
    </div>
  );
}

function useTeam(id: number) {
  const [t, setT] = useState<TeamDetail | null>(null);
  useEffect(() => {
    let live = true;
    setT(null);
    fetch(`/data/teams/${id}.json`).then((r) => r.json()).then((d) => live && setT(d)).catch(() => {});
    return () => { live = false; };
  }, [id]);
  return t;
}

export function GamePlanner({ s }: { s: Summary }) {
  const byName = useMemo(() => [...s.teams].sort((a, b) => a.name.localeCompare(b.name)), [s.teams]);
  const comps = useMemo(() => [...new Set(s.teams.map((t) => t.comp))].sort(), [s.teams]);
  const find = (n: string) => s.teams.find((t) => t.name === n)?.id ?? s.teams[0].id;
  const [usId, setUs] = useState(find("Leicester City"));
  const [themId, setThem] = useState(find("Arsenal"));
  const [venue, setVenue] = useState(1);
  const us = s.teams.find((t) => t.id === usId)!;
  const them = s.teams.find((t) => t.id === themId)!;
  const themDetail = useTeam(themId);
  const usDetail = useTeam(usId);
  const [tab, setTab] = useState<"board" | "plan" | "scout">("board");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const u = Number(q.get("us")), t = Number(q.get("them"));
    const has = (id: number) => s.teams.some((x) => x.id === id);
    if (has(t)) { setThem(t); if (!has(u) && t === usId) setUs(s.teams.find((x) => x.id !== t)!.id); }
    if (has(u)) setUs(u);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const plan = useMemo(() => buildPlan(s, us, them, venue), [s, us, them, venue]);
  const mine = styleProbs(us);
  const theirs = styleProbs(them);
  const natural = [0, 1, 2].map((c) => plan.reduce((acc, r) => acc + r.probs[c] * mine[r.style], 0));
  const ranked = [...plan].sort((a, b) => b.ep - a.ep);
  const realistic = ranked.find((r) => r.usage >= 0.1) ?? ranked[0];
  const bold = ranked[0];
  const uplift = realistic.ep - expPts(natural);
  const brief = themDetail ? scoutingBrief(s, themDetail) : null;
  const sig = themDetail ? [...themDetail.playbook].filter((p) => p.count >= 8).sort((a, b) => b.lift - a.lift)[0] : null;
  const weak = themDetail ? [...themDetail.weakness].sort((a, b) => b.vs_league - a.vs_league)[0] : null;
  const crossLeague = us.comp !== them.comp;

  const TeamSelect = ({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) => (
    <label className="grid grid-cols-1 gap-1 text-xs text-muted">
      {label}
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} className="text-sm">
        {comps.map((c) => (
          <optgroup key={c} label={c}>
            {byName.filter((t) => t.comp === c).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 rounded-2xl border border-line bg-panel p-4 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end">
        <TeamSelect label="Your team" value={usId} onChange={setUs} />
        <button onClick={() => { setUs(themId); setThem(usId); }} className="h-10 rounded-lg border border-line px-3 text-sm text-muted hover:text-text" aria-label="Swap teams">⇄</button>
        <TeamSelect label="Opponent" value={themId} onChange={setThem} />
        <div className="grid grid-cols-1 gap-1 text-xs text-muted">
          Venue
          <div className="flex rounded-lg border border-line p-0.5">
            {VENUES.map((v) => (
              <button key={v.label} onClick={() => setVenue(v.v)} className={`rounded-md px-3 py-1.5 text-sm ${venue === v.v ? "bg-accent font-semibold text-bg" : "text-muted"}`}>{v.label}</button>
            ))}
          </div>
        </div>
      </div>
      {usId === themId && <p className="text-sm text-bad">Pick two different teams.</p>}
      {crossLeague && <p className="text-xs text-muted">⚠ Cross-league fixture: Elo ratings are computed within each league, so the strength comparison is approximate.</p>}

      <div className="flex gap-1 rounded-xl border border-line bg-panel p-1 text-sm sm:w-fit">
        {([["board", "① Match Board", "Both XIs, duels, strengths & weaknesses"], ["plan", "② Game Plan", "Which tactic to play"], ["scout", "③ Scouting", "Their moves and weak spots"]] as const).map(([k, l, h]) => (
          <button key={k} onClick={() => setTab(k)} title={h}
            className={`flex-1 rounded-lg px-2 py-2 text-xs font-medium whitespace-nowrap transition sm:flex-none sm:px-4 sm:text-sm ${tab === k ? "bg-accent text-bg" : "text-muted hover:text-text"}`}>{l}</button>
        ))}
      </div>

      {tab === "board" && (usDetail && themDetail
        ? <MatchBoard s={s} us={usDetail} them={themDetail} />
        : <div className="grid grid-cols-1 h-96 place-items-center rounded-2xl border border-line bg-panel text-sm text-muted">Loading squads…</div>)}

      {tab === "plan" && (<>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.2fr_1fr]">
        <section className="relative overflow-hidden rounded-2xl border border-accent/40 bg-panel p-6">
          <div className="absolute inset-0 bg-glow opacity-70" />
          <div className="relative">
            <div className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Recommended GamePlan</div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <span className="h-4 w-4 rounded-full" style={{ background: s.styles[realistic.style].color }} />
              <span className="font-display text-3xl font-bold">{s.styles[realistic.style].name}</span>
            </div>
            <p className="mt-2 text-sm text-muted">
              {us.name} play this way in {(realistic.usage * 100).toFixed(0)}% of matches, so it&apos;s a realistic plan. The projected change versus your usual style mix is{" "}
              <span className={uplift >= 0 ? "text-accent font-semibold" : "text-bad font-semibold"}>{uplift >= 0 ? "+" : ""}{uplift.toFixed(2)} expected points</span>.
            </p>
            <div className="mt-5 grid grid-cols-3 gap-3 text-center">
              {[["Win", realistic.probs[2], "text-accent"], ["Draw", realistic.probs[1], "text-text"], ["Loss", realistic.probs[0], "text-bad"]].map(([l, v, c]) => (
                <div key={l as string} className="rounded-xl border border-line bg-panel2/80 py-3">
                  <div className="text-[11px] uppercase tracking-widest text-muted">{l as string}</div>
                  <div className={`font-display text-3xl font-bold tabular-nums ${c}`}>{((v as number) * 100).toFixed(0)}%</div>
                </div>
              ))}
            </div>
            <div className="mt-4"><WDL p={realistic.probs} tall /></div>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
              <span>Baseline (usual mix): <b className="text-text">{(natural[2] * 100).toFixed(0)}% W</b> · {expPts(natural).toFixed(2)} xPts</span>
              {bold.style !== realistic.style && (
                <span>Bold option: <b style={{ color: s.styles[bold.style].color }}>{s.styles[bold.style].name}</b> ({bold.ep.toFixed(2)} xPts, used {(bold.usage * 100).toFixed(0)}%)</span>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-line bg-panel p-5">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold text-accent">{us.name}</span>
            <span className="text-xs text-muted">Tactical fingerprints</span>
            <span className="font-semibold text-accent2">{them.name}</span>
          </div>
          <Radar axes={s.radar_axes} series={[{ values: us.radar, color: "var(--accent)" }, { values: them.radar, color: "var(--accent2)" }]} size={340} />
          <div className="grid grid-cols-2 gap-2 text-center text-xs text-muted">
            <div>Elo <b className="text-text">{us.elo.toFixed(0)}</b> · {us.ppg} ppg</div>
            <div>Elo <b className="text-text">{them.elo.toFixed(0)}</b> · {them.ppg} ppg</div>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-line bg-panel p-5">
        <h3 className="font-display font-semibold">Every plan, simulated</h3>
        <p className="mb-4 text-sm text-muted">Win/draw/loss probabilities for each style {us.name} could play, averaged over how {them.name} actually line up. Columns on the right show the result against each opponent style; wider columns are styles {them.name} use more often.</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-muted">
                <th className="pb-2 font-normal">Your style</th>
                <th className="pb-2 font-normal">W / D / L</th>
                <th className="pb-2 text-right font-normal">xPts</th>
                <th className="pb-2 text-right font-normal">You use it</th>
                <th className="pb-2 pl-4 font-normal">Win % if they play…</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((r) => (
                <tr key={r.style} className={`border-t border-line ${r.style === realistic.style ? "bg-accent/5" : ""}`}>
                  <td className="py-2 pr-3">
                    <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: s.styles[r.style].color }} />{s.styles[r.style].name}</span>
                  </td>
                  <td className="w-48 py-2 pr-3"><WDL p={r.probs} /><div className="mt-0.5 text-[10px] text-muted tabular-nums">{(r.probs[2] * 100).toFixed(0)} / {(r.probs[1] * 100).toFixed(0)} / {(r.probs[0] * 100).toFixed(0)}</div></td>
                  <td className="py-2 text-right font-semibold tabular-nums">{r.ep.toFixed(2)}</td>
                  <td className="py-2 text-right tabular-nums text-muted">{(r.usage * 100).toFixed(0)}%</td>
                  <td className="py-2 pl-4">
                    <div className="flex gap-0.5">
                      {r.byOpp.map((p, b) => (
                        <div key={b} title={`vs ${s.styles[b].name}: ${(p[2] * 100).toFixed(0)}% win`}
                          className="h-7 rounded-sm text-center text-[10px] leading-7 tabular-nums"
                          style={{ flexGrow: 0.15 + theirs[b] * 3, flexBasis: 0, background: `rgba(198,244,50,${(p[2] * 0.9).toFixed(2)})`, color: p[2] > 0.45 ? "var(--bg)" : "var(--text)" }}>
                          {(p[2] * 100).toFixed(0)}
                        </div>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-muted">
          {s.styles.map((st) => <span key={st.id} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: st.color }} />{st.name} <b className="text-text">{(theirs[st.id] * 100).toFixed(0)}%</b></span>)}
        </div>
      </section>

      </>)}

      {tab === "scout" && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-line bg-panel p-5">
          <h3 className="font-display font-semibold">Scouting brief: {them.name}</h3>
          {!brief ? <p className="mt-3 text-sm text-muted">Loading scouting data…</p> : (
            <div className="mt-4 grid grid-cols-1 gap-5">
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-accent">How to hurt them</div>
                <ul className="space-y-2 text-sm">{brief.attack.map((b, i) => <li key={i} className="flex gap-2"><span className="text-accent">▸</span>{b}</li>)}</ul>
              </div>
              <div>
                <div className="mb-2 text-xs font-semibold uppercase tracking-widest text-bad">What to shut down</div>
                <ul className="space-y-2 text-sm">{brief.defend.map((b, i) => <li key={i} className="flex gap-2"><span className="text-bad">▸</span>{b}</li>)}</ul>
              </div>
            </div>
          )}
          <Link href={`/teams/${them.id}`} className="mt-5 inline-block text-xs text-muted hover:text-accent">Full {them.name} dossier →</Link>
        </section>
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          {sig && (
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="text-xs uppercase tracking-widest text-bad">Their signature move</div>
              <div className="mt-1 text-sm font-medium">{s.patterns[sig.pattern].name}</div>
              <div className="mt-2"><Pitch><PatternLayer pattern={s.patterns[sig.pattern]} color="var(--bad)" id={`sig-${them.id}`} /></Pitch></div>
              <div className="mt-2 text-xs text-muted">{sig.count} shots · {(sig.lift).toFixed(2)}× league rate</div>
            </div>
          )}
          {weak && (
            <div className="rounded-2xl border border-line bg-panel p-4">
              <div className="text-xs uppercase tracking-widest text-accent">Their Achilles heel</div>
              <div className="mt-1 text-sm font-medium">{s.patterns[weak.pattern].name}</div>
              <div className="mt-2"><Pitch><PatternLayer pattern={s.patterns[weak.pattern]} id={`weak-${them.id}`} /></Pitch></div>
              <div className="mt-2 text-xs text-muted">{weak.xg_pm.toFixed(2)} xG conceded per match ({weak.vs_league >= 0 ? "+" : ""}{weak.vs_league.toFixed(2)} vs league)</div>
            </div>
          )}
        </section>
      </div>
      )}
      <p className="text-xs text-muted">
        Model: multinomial logistic regression on Elo difference, venue and the style-pair interaction (cross-validated; see the <Link className="underline" href="/lab">Model Lab</Link>).
        Styles describe how a team actually played in a match, so treat these numbers as associations rather than guaranteed causal effects.
      </p>
    </div>
  );
}
