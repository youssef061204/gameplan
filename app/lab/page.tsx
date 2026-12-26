import { getSummary } from "@/lib/data";
import { Card, PageHeader, Stat } from "@/components/ui";

export const metadata = { title: "Model Lab · GamePlan" };

export default function Lab() {
  const s = getSummary();
  const m = s.model;
  const sil = Object.entries(s.silhouette);
  const maxSil = Math.max(...sil.map(([, v]) => v));
  const pre = Object.entries(m.prematch);
  const bestPre = Math.min(...pre.map(([, v]) => v.logloss));
  const steps = [
    ["Extract", `${s.meta.matches.toLocaleString()} StatsBomb event files (~3.5k events each) are reduced to per-team tactical summaries: ${s.features.length} style features, pass networks, heatmaps, lineups, player stats and every possession that ended in a shot.`],
    ["Discover styles", `The features are standardised and clustered with K-means (k=${s.styles.length}). Clusters are named by Hungarian-matching their centres against football archetypes.`],
    ["Adjust for strength", "Elo ratings (K=20, home advantage, goal-margin multiplier) and season xG difference predict the expected result. Matchup cells average the residual and are shrunk toward 0 when samples are small."],
    ["GamePlan model", `Multinomial logistic regression: P(W/D/L | Elo diff, venue, our style, their style, style×style). Regularisation C=${m.C} chosen by 5-fold CV with folds grouped by match.`],
    ["Mine playbooks", `${s.meta.chains.toLocaleString()} shot-ending possession chains are resampled to 8 points by arc length and clustered into ${s.patterns.length} patterns. Team usage and concession are compared with league rates.`],
    ["Rate players", "Per-90 output (shots/xG, key passes, progressive passing, dribbles, tackles and interceptions, pressures, saves) becomes percentiles within the player's role, then a role-weighted overall rating. Low-minute players are pulled toward average."],
  ];
  return (
    <div>
      <PageHeader kicker="Research" title="Model Lab">
        How GamePlan works, how well it does, and where it falls short.
      </PageHeader>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="GamePlan model log-loss" value={m.cv.logloss.toFixed(3)} hint={`Elo-only: ${m.elo_only_cv.logloss.toFixed(3)} (lower is better)`} />
        <Stat label="GamePlan model accuracy" value={`${(m.cv.accuracy * 100).toFixed(1)}%`} hint={`Elo-only: ${(m.elo_only_cv.accuracy * 100).toFixed(1)}%`} />
        <Stat label="Naive baseline accuracy" value={`${(Math.max(...m.base_rate) * 100).toFixed(1)}%`} hint="share of the most common result" />
        <Stat label="Team-matches clustered" value={s.meta.team_matches.toLocaleString()} />
      </div>

      <section className="research-decisions">
        <div><p className="decision-kicker">METRICA GAME 2 ? HELD-OUT</p><h2>Receiver choice</h2><p>686 eligible passes from 964 annotated passes. The detected ball carrier and playable receiver must match the causal tracking frame. The nearest teammate is a strong baseline.</p></div>
        <div className="research-chart">{[{name:"Expected net threat",one:19.97,three:62.68},{name:"Shortest pass",one:30.76,three:71.87},{name:"Estimated completion",one:3.94,three:48.69}].map(row=><div key={row.name}><p>{row.name}<span>{row.one.toFixed(1)}% / {row.three.toFixed(1)}%</span></p><div className="research-track"><i style={{width:row.three+"%"}}/><b style={{width:row.one+"%"}}/></div></div>)}<small>Top 1 (citron) ? Top 3 (green)</small></div>
      </section>
      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Pipeline</h2>
      <ol className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {steps.map(([t, d], i) => (
          <li key={t} className="rounded-2xl border border-line bg-panel p-5">
            <div className="font-display text-3xl font-bold text-accent/40">{String(i + 1).padStart(2, "0")}</div>
            <div className="font-display mt-1 font-semibold">{t}</div>
            <p className="mt-1 text-sm text-muted">{d}</p>
          </li>
        ))}
      </ol>

      <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Does tactical identity predict results before kick-off?" subtitle={`Time-split test on the last ${m.prematch_n_test} team-matches, using each team's rolling 10-match tactical profile`}>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-muted"><th className="pb-2 font-normal">Model</th><th className="pb-2 text-right font-normal">Log-loss</th><th className="pb-2 text-right font-normal">Accuracy</th></tr></thead>
            <tbody>
              {pre.map(([k, v]) => (
                <tr key={k} className="border-t border-line">
                  <td className="py-2">{k}</td>
                  <td className={`py-2 text-right tabular-nums ${v.logloss === bestPre ? "text-accent font-semibold" : ""}`}>{v.logloss.toFixed(4)}</td>
                  <td className="py-2 text-right tabular-nums">{(v.accuracy * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-4 text-sm text-muted">
            <b className="text-text">Honest finding:</b> a team&apos;s general tactical identity adds little predictive power beyond team strength (Elo). Tactics matter in the specific style-vs-style matchup a team chooses on the day. That&apos;s why GamePlan focuses on matchups rather than labelling a style as simply &quot;good&quot;.
          </p>
        </Card>
        <Card title="How many styles?" subtitle="Silhouette score by number of clusters (higher = more separated)">
          <div className="flex h-40 items-end gap-3">
            {sil.map(([k, v]) => (
              <div key={k} className="flex flex-1 flex-col items-center gap-1">
                <span className="text-[11px] tabular-nums text-muted">{v.toFixed(3)}</span>
                <div className={`w-full rounded-t-md ${Number(k) === s.styles.length ? "bg-accent" : "bg-panel2"}`} style={{ height: `${(v / maxSil) * 100}%` }} />
                <span className="text-xs">{k}</span>
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-muted">
            Football styles sit on a continuum rather than in hard boxes, so silhouette scores are modest at any k. We use k={s.styles.length}, which keeps the archetypes distinct and easy to read while leaving enough matches in each matchup cell.
          </p>
        </Card>
      </div>

      <Card className="mt-6" title="Caveats">
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted">
          <li><b className="text-text">Game state.</b> Styles are measured from how a team actually played in a match. Teams that go behind push forward, which is part of why &quot;High Press &amp; Siege&quot; underperforms. Matchup edges are associations, not proof that a style causes the result.</li>
          <li><b className="text-text">One season.</b> The data covers 2015/16 in the Premier League, La Liga, Serie A and Ligue 1 in full, plus a partial Bundesliga season (Leverkusen&apos;s matches only). Elo is computed within each league.</li>
          <li><b className="text-text">Player ratings</b> come only from event data and ignore off-ball positioning, and goalkeepers are rated on a small set of actions. Treat them as profile scores, not true quality.</li>
          <li><b className="text-text">Attribution.</b> Data provided by StatsBomb Open Data under their user agreement.</li>
        </ul>
      </Card>
    </div>
  );
}
