import { getSummary } from "@/lib/data";
import { Card, PageHeader, TeamLink, pct, signed } from "@/components/ui";

export const metadata = { title: "Tactical Styles · GamePlan" };

export default function StylesPage() {
  const s = getSummary();
  const fmt = (k: string, v: number) => {
    if (["possession", "long_ball_pct", "width", "field_tilt", "gk_short", "counter_shot_share"].includes(k)) return pct(v);
    return v.toFixed(1);
  };
  return (
    <div>
      <PageHeader kicker="Unsupervised ML" title="Tactical styles, discovered from data">
        Each team&apos;s performance in each match becomes a {s.features.length}-dimensional tactical fingerprint: possession, directness, pressing (PPDA), press height, line height, crossing, width, counter-attacks and more.
        K-means clustering on {s.meta.team_matches.toLocaleString()} fingerprints finds {s.styles.length} recurring styles. Each style is then named by matching its centre against football archetypes.
      </PageHeader>

      <div className="grid grid-cols-1 gap-5">
        {s.styles.map((st) => (
          <Card key={st.id} className="scroll-mt-20" title={
            <span id={`style-${st.id}`} className="flex items-center gap-2 text-xl"><span className="h-3.5 w-3.5 rounded-full" style={{ background: st.color }} />{st.name}</span>
          } subtitle={`${st.count} team-matches (${pct(st.share)}) · ${st.ppg.toFixed(2)} pts/match · strength-adjusted ${signed(st.adj_pts)}`}>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.4fr_1fr]">
              <div>
                <div className="mb-2 text-xs uppercase tracking-widest text-muted">Style DNA (z-score vs all matches)</div>
                <div className="grid grid-cols-1 gap-1.5">
                  {s.features.map((f, i) => {
                    const z = st.z[i];
                    const w = Math.min(Math.abs(z) / 2.5, 1) * 50;
                    const strong = Math.abs(z) >= 0.6;
                    return (
                      <div key={f.key} className="grid grid-cols-[9.5rem_1fr_3.5rem] items-center gap-2 text-xs">
                        <span className={strong ? "text-text" : "text-muted"}>{f.label}</span>
                        <div className="relative h-2 rounded-full bg-panel2">
                          <div className="absolute top-0 h-2 w-px bg-[color:var(--grid)]" style={{ left: "50%" }} />
                          <div className="absolute top-0 h-2 rounded-full" style={{
                            left: z >= 0 ? "50%" : `${50 - w}%`, width: `${w}%`, background: st.color, opacity: strong ? 1 : 0.45,
                          }} />
                        </div>
                        <span className="text-right tabular-nums text-muted">{fmt(f.key, st.raw[f.key])}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-5">
                <div>
                  <div className="mb-2 text-xs uppercase tracking-widest text-muted">Signature traits</div>
                  <div className="flex flex-wrap gap-2">
                    {st.traits.map((t) => (
                      <span key={t.label} className="rounded-lg border border-line bg-panel2 px-2.5 py-1 text-sm">
                        {t.dir === "high" ? "▲" : "▼"} {t.dir === "high" ? "High" : "Low"} {t.label.toLowerCase()}
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="mb-2 text-xs uppercase tracking-widest text-muted">Teams that play it most</div>
                  <ol className="grid grid-cols-1 gap-1 text-sm">
                    {st.exemplars.map((e) => (
                      <li key={e.id} className="flex justify-between"><TeamLink id={e.id} name={e.name} /><span className="text-muted tabular-nums">{e.n} matches</span></li>
                    ))}
                  </ol>
                </div>
                <div>
                  <div className="mb-2 text-xs uppercase tracking-widest text-muted">Best counter (from matchup matrix)</div>
                  {s.counters[st.id].ranking.slice(0, 2).map((r) => (
                    <div key={r.style} className="flex items-center justify-between text-sm">
                      <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: s.styles[r.style].color }} />{s.styles[r.style].name}</span>
                      <span className="tabular-nums text-accent">{signed(r.adj_pts)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
