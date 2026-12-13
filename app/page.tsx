import Link from "next/link";
import { getSummary } from "@/lib/data";
import { Card, Stat, StyleChip, signed, pct } from "@/components/ui";
import { Pitch } from "@/components/Pitch";
import { PatternLayer } from "@/components/PitchLayers";

export default function Home() {
  const s = getSummary();
  const styles = s.styles;
  const bestStyle = [...styles].sort((a, b) => b.adj_pts - a.adj_pts)[0];
  const worstStyle = [...styles].sort((a, b) => a.adj_pts - b.adj_pts)[0];

  const cells: { a: number; b: number; adj: number; n: number; win: number }[] = [];
  s.matrix.forEach((row, a) => row.forEach((c, b) => {
    if (a !== b && "win" in c && c.n >= 30) cells.push({ a, b, adj: c.adj_pts, n: c.n, win: c.win });
  }));
  cells.sort((x, y) => y.adj - x.adj);
  const topEdges = cells.slice(0, 3);
  const deadliest = [...s.patterns].filter((p) => !p.name.startsWith("Corner")).sort((a, b) => b.xg_per_shot - a.xg_per_shot)[0];
  const lift = s.model.elo_only_cv.logloss - s.model.cv.logloss;

  return (
    <div>
      <section className="relative -mx-4 overflow-hidden px-4 pb-14 pt-16 sm:-mx-6 sm:px-6">
        <div className="absolute inset-0 bg-glow" />
        <div className="absolute inset-0 grid-bg opacity-60" />
        <div className="relative grid grid-cols-1 items-center gap-10 lg:grid-cols-[1.15fr_1fr]">
          <div className="rise">
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-panel/70 px-3 py-1 text-xs text-muted">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {s.meta.matches.toLocaleString()} matches · {s.meta.team_matches.toLocaleString()} tactical fingerprints · {s.meta.chains.toLocaleString()} attacking moves
            </p>
            <h1 className="font-display mt-5 text-4xl font-bold leading-[1.05] tracking-tight sm:text-[3.6rem]">
              <span className="whitespace-nowrap">Know which tactics</span> win <span className="whitespace-nowrap text-accent">before kick-off.</span>
            </h1>
            <p className="mt-5 max-w-xl text-lg text-muted">
              GamePlan reads every pass, press and shot from Europe&apos;s top five leagues. Its machine learning finds the tactical styles teams really play, measures which styles beat which, and builds a game plan against any opponent.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/gameplan" className="rounded-xl bg-accent px-5 py-3 font-semibold text-bg transition hover:brightness-110">Generate a GamePlan →</Link>
              <Link href="/livemode" className="rounded-xl border border-line bg-panel px-5 py-3 font-semibold transition hover:border-accent"><span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-bad" />Live Mode: track a match live</Link>
              <Link href="/matchups" className="rounded-xl border border-line bg-panel px-5 py-3 font-semibold transition hover:border-accent">Explore the matchup matrix</Link>
            </div>
          </div>
          <div className="rise rounded-2xl border border-line bg-panel/80 p-4 shadow-2xl shadow-black/50" style={{ animationDelay: ".15s" }}>
            <div className="mb-2 flex items-center justify-between text-xs text-muted">
              <span>Most dangerous open-play pattern</span>
              <span className="text-accent">{deadliest.xg_per_shot.toFixed(3)} xG / shot</span>
            </div>
            <Pitch>
              <PatternLayer pattern={deadliest} id="hero" />
            </Pitch>
            <p className="mt-2 text-sm font-medium">{deadliest.name}</p>
          </div>
        </div>
      </section>

      <Link href="/livemode" className="group mb-6 block overflow-hidden rounded-2xl border border-line bg-panel transition hover:border-accent/60">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 p-5">
          <span className="inline-flex items-center gap-2 text-xs font-bold tracking-widest text-bad"><span className="h-2 w-2 animate-pulse rounded-full bg-bad" />NEW · LIVE MODE</span>
          <p className="min-w-0 flex-1 text-sm text-muted"><b className="text-text">Track a match as it happens.</b> A 3D digital twin rebuilt from live tracking or your own video, with pitch control, trained 1–5 s movement forecasts, counterfactual pass simulation and a grounded analyst. Every number is measured on a held-out match.</p>
          <span className="text-sm font-semibold text-accent transition group-hover:translate-x-1">Go live →</span>
        </div>
      </Link>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Leagues" value={s.meta.competitions.length} hint={s.meta.competitions.join(" · ")} />
        <Stat label="Tactical styles found" value={styles.length} hint="unsupervised clustering" />
        <Stat label="Attacking patterns" value={s.patterns.length} hint="mined from shot chains" />
        <Stat label="Model lift over Elo" value={signed(lift, 3)} hint="log-loss, 5-fold CV" />
      </div>

      <h2 className="font-display mt-14 mb-4 text-2xl font-bold">What the machine learned</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card title="Winningest style vs expectation" subtitle="Points above what team strength predicts">
          <StyleChip style={bestStyle} />
          <p className="font-display mt-3 text-4xl font-bold text-accent">{signed(bestStyle.adj_pts)}</p>
          <p className="mt-1 text-sm text-muted">points per match above expectation over {bestStyle.count} team-matches. Exemplars: {bestStyle.exemplars.slice(0, 3).map((e) => e.name).join(", ")}.</p>
        </Card>
        <Card title="The style that underperforms" subtitle="Often a sign of a team chasing the game">
          <StyleChip style={worstStyle} />
          <p className="font-display mt-3 text-4xl font-bold text-bad">{signed(worstStyle.adj_pts)}</p>
          <p className="mt-1 text-sm text-muted">points per match vs expectation. Teams that end up playing this way usually trail and push forward.</p>
        </Card>
        <Card title="Biggest tactical mismatches" subtitle="Strength-adjusted, n ≥ 30">
          <ul className="space-y-3">
            {topEdges.map((e) => (
              <li key={`${e.a}-${e.b}`} className="text-sm">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StyleChip style={styles[e.a]} small /> <span className="text-muted">beats</span> <StyleChip style={styles[e.b]} small />
                </div>
                <div className="mt-1 text-xs text-muted"><span className="text-accent font-semibold">{signed(e.adj)}</span> pts/match · {pct(e.win)} wins · n={e.n}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <h2 className="font-display mt-14 mb-4 text-2xl font-bold">The {styles.length} tactical archetypes</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {styles.map((st) => (
          <Link key={st.id} href={`/styles#style-${st.id}`} className="group rounded-2xl border border-line bg-panel p-4 transition hover:border-[color:var(--accent)]">
            <div className="flex items-center justify-between">
              <span className="h-3 w-3 rounded-full" style={{ background: st.color }} />
              <span className="text-xs text-muted">{pct(st.share)} of matches</span>
            </div>
            <div className="font-display mt-3 font-semibold group-hover:text-accent">{st.name}</div>
            <div className="mt-2 flex flex-wrap gap-1">
              {st.traits.slice(0, 3).map((t) => (
                <span key={t.label} className="rounded-md bg-panel2 px-1.5 py-0.5 text-[11px] text-muted">{t.dir === "high" ? "↑" : "↓"} {t.label}</span>
              ))}
            </div>
          </Link>
        ))}
        <Link href="/gameplan" className="flex flex-col justify-center rounded-2xl border border-dashed border-line p-4 text-sm text-muted transition hover:border-accent hover:text-text">
          <span className="font-display text-base font-semibold text-text">Which one should you play?</span>
          Ask GamePlan AI →
        </Link>
      </div>
    </div>
  );
}
