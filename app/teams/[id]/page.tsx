import Link from "next/link";
import { notFound } from "next/navigation";
import { getSummary, getTeam } from "@/lib/data";
import { Card, Stat, StyleBar, StyleChip, signed } from "@/components/ui";
import { Radar } from "@/components/Radar";
import { TeamPitchPanel } from "@/components/TeamPitchPanel";
import { Pitch } from "@/components/Pitch";
import { PatternLayer } from "@/components/PitchLayers";
import { SquadBoard } from "@/components/MatchBoard";

export function generateStaticParams() {
  return getSummary().teams.map((t) => ({ id: String(t.id) }));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = getSummary().teams.find((x) => String(x.id) === id);
  return { title: t ? `${t.name} · Tactical dossier · GamePlan` : "Team · GamePlan" };
}

export default async function TeamPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getSummary();
  const t = getTeam(id);
  if (!t) notFound();
  const primary = s.styles[t.primary_style];
  const signature = [...t.playbook].filter((p) => p.count >= 8).sort((a, b) => b.lift - a.lift).slice(0, 3);
  const weak = [...t.weakness].sort((a, b) => b.vs_league - a.vs_league).slice(0, 3);
  const bestVs = t.vs_style.map((v, i) => ({ ...v, i })).filter((v): v is typeof v & { ppg: number; adj_pts: number; xgd: number } => v.n >= 3);
  const nemesis = [...bestVs].sort((a, b) => a.adj_pts - b.adj_pts)[0];
  const favourite = [...bestVs].sort((a, b) => b.adj_pts - a.adj_pts)[0];

  return (
    <div>
      <div className="mb-8 mt-4 flex flex-wrap items-end justify-between gap-6">
        <div>
          <Link href="/teams" className="text-xs text-muted hover:text-accent">← All teams</Link>
          <h1 className="font-display mt-2 text-4xl font-bold tracking-tight">{t.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            <span>{t.comp} 2015/16</span><span>·</span>
            <span>{t.formation ? t.formation.split("").join("-") : "—"}</span><span>·</span>
            <StyleChip style={primary} />
          </div>
        </div>
        <Link href={`/gameplan?them=${t.id}`} className="rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-bg hover:brightness-110">Build a GamePlan vs {t.name} →</Link>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Record" value={`${t.w}-${t.d}-${t.l}`} hint={`${t.matches} matches`} />
        <Stat label="Points / match" value={t.ppg.toFixed(2)} />
        <Stat label="Goals" value={`${t.gf}:${t.ga}`} />
        <Stat label="xG / xGA per match" value={`${t.xg.toFixed(2)} / ${t.xga.toFixed(2)}`} />
        <Stat label="Final Elo" value={t.elo.toFixed(0)} />
      </div>

      <Card className="mt-6" title="Squad & scouting summary" subtitle="Who plays, what they're good at, and how to beat them">
        <SquadBoard s={s} team={t} />
      </Card>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1.5fr]">
        <Card title="Tactical fingerprint" subtitle="Percentile among the Big-5 league teams">
          <Radar axes={s.radar_axes} series={[{ values: t.radar, color: primary.color }]} size={360} />
        </Card>
        <Card title="On the pitch">
          <TeamPitchPanel team={t} />
        </Card>
      </div>

      <Card className="mt-6" title="Tactical timeline" subtitle="The style the model detected in every match. Hover for details.">
        <StyleBar dist={t.style_dist} styles={s.styles} height={12} />
        <div className="mt-2 mb-4 flex flex-wrap gap-3 text-[11px] text-muted">
          {s.styles.map((st, i) => t.style_dist[i] > 0 && <span key={st.id} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: st.color }} />{st.name} {t.style_dist[i]}</span>)}
        </div>
        <div className="flex flex-wrap gap-1">
          {t.timeline.map((m, i) => {
            const res = m.gf > m.ga ? "W" : m.gf === m.ga ? "D" : "L";
            return (
              <Link key={i} href={`/live?match=${m.match_id}`} className="group relative" aria-label={`Replay ${m.opp} ${m.gf}-${m.ga}`}>
                <div className="flex h-12 w-7 flex-col items-center justify-between rounded-md border border-line py-1 text-[10px] font-bold"
                  style={{ background: `${s.styles[m.style].color}33`, borderColor: s.styles[m.style].color }}>
                  <span className={res === "W" ? "text-accent" : res === "L" ? "text-bad" : "text-muted"}>{res}</span>
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.styles[m.opp_style].color }} />
                </div>
                <div className="pointer-events-none absolute bottom-14 left-1/2 z-10 hidden w-56 -translate-x-1/2 rounded-lg border border-line bg-bg p-2 text-xs shadow-xl group-hover:block">
                  <div className="font-semibold">{m.home ? "vs" : "@"} {m.opp} · {m.gf}-{m.ga}</div>
                  <div className="text-muted">{m.date} · xG {m.xg}-{m.xga} · {(m.possession * 100).toFixed(0)}% poss</div>
                  <div style={{ color: s.styles[m.style].color }}>{s.styles[m.style].name}</div>
                  <div className="text-muted">vs <span style={{ color: s.styles[m.opp_style].color }}>{s.styles[m.opp_style].name}</span></div>
                  <div className="mt-1 text-accent">Click to replay with live analysis →</div>
                </div>
              </Link>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted">Box colour = {t.name}&apos;s style · dot = opponent&apos;s style · click any match to replay it in the Live Lab</p>
      </Card>

      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Playbook: signature moves</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {signature.map((p, i) => {
          const pat = s.patterns[p.pattern];
          return (
            <Card key={p.pattern} title={pat.name} subtitle={`${p.count} shots · ${p.xg.toFixed(1)} xG · ${p.lift.toFixed(2)}× league usage`}>
              <Pitch><PatternLayer pattern={pat} id={`sig${i}`} /></Pitch>
            </Card>
          );
        })}
      </div>

      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Achilles heel: how they get hurt</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {weak.map((w, i) => {
          const pat = s.patterns[w.pattern];
          return (
            <Card key={w.pattern} title={pat.name} subtitle={`${w.xg_pm.toFixed(2)} xG conceded per match · ${w.vs_league > 0.01 ? `${signed(w.vs_league)} worse than league` : "about league average"}`}>
              <Pitch><PatternLayer pattern={pat} color="var(--bad)" id={`wk${i}`} /></Pitch>
            </Card>
          );
        })}
      </div>

      <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card title="Results against each style" subtitle="Points per match and strength-adjusted edge">
          <div className="space-y-2">
            {t.vs_style.map((v, i) => (
              <div key={i} className="grid grid-cols-[11rem_1fr_4rem_3rem] items-center gap-3 text-sm">
                <span className="flex items-center gap-2 truncate"><span className="h-2 w-2 flex-none rounded-full" style={{ background: s.styles[i].color }} />{s.styles[i].name}</span>
                {"ppg" in v ? (
                  <>
                    <div className="relative h-2 rounded-full bg-panel2">
                      <div className="absolute top-0 h-2 w-px bg-[color:var(--grid)]" style={{ left: "50%" }} />
                      <div className={`absolute top-0 h-2 rounded-full ${v.adj_pts >= 0 ? "bg-accent" : "bg-bad"}`}
                        style={{ left: v.adj_pts >= 0 ? "50%" : `${50 - Math.min(Math.abs(v.adj_pts) / 1.2, 1) * 50}%`, width: `${Math.min(Math.abs(v.adj_pts) / 1.2, 1) * 50}%` }} />
                    </div>
                    <span className={`text-right tabular-nums ${v.adj_pts >= 0 ? "text-accent" : "text-bad"}`}>{signed(v.adj_pts)}</span>
                    <span className="text-right text-xs text-muted tabular-nums">n={v.n}</span>
                  </>
                ) : <span className="col-span-3 text-xs text-muted">never faced</span>}
              </div>
            ))}
          </div>
          {favourite && nemesis && (
            <p className="mt-4 text-sm text-muted">
              Thrives against <b style={{ color: s.styles[favourite.i].color }}>{s.styles[favourite.i].name}</b>; nemesis style is <b style={{ color: s.styles[nemesis.i].color }}>{s.styles[nemesis.i].name}</b>.
            </p>
          )}
        </Card>
        <Card title="Tactical twins" subtitle="Most similar fingerprints (cosine similarity)">
          <ol className="space-y-2">
            {t.twins.map((tw) => (
              <li key={tw.id} className="flex items-center justify-between gap-2 text-sm">
                <Link href={`/teams/${tw.id}`} className="hover:text-accent">{tw.name}</Link>
                <span className="flex items-center gap-2">
                  <span className="h-1.5 w-20 rounded-full bg-panel2"><span className="block h-1.5 rounded-full bg-accent2" style={{ width: `${Math.max(tw.sim, 0) * 100}%` }} /></span>
                  <span className="w-10 text-right text-xs tabular-nums text-muted">{(tw.sim * 100).toFixed(0)}%</span>
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-5 text-xs uppercase tracking-widest text-muted">Formations used</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {Object.entries(t.formations).map(([f, n]) => (
              <span key={f} className="rounded-md border border-line bg-panel2 px-2 py-1 text-xs">{f.split("").join("-")} <b className="text-muted">×{n}</b></span>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
