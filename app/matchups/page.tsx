import { getSummary } from "@/lib/data";
import { Card, PageHeader, signed, pct } from "@/components/ui";
import { MatchupMatrix, StyleSlayers } from "@/components/MatchupMatrix";

export const metadata = { title: "Matchup Matrix · GamePlan" };

export default function Matchups() {
  const s = getSummary();
  const forms = s.formations;
  return (
    <div>
      <PageHeader kicker="Tactic vs tactic" title="What beats what">
        Every match in the dataset is a pair of tactical styles. The grid shows how each style does against each other style after removing team strength, so it measures the tactics, not the talent.
      </PageHeader>

      <Card className="mb-6"><MatchupMatrix s={s} /></Card>

      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Counter-tactic cheat sheet</h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {s.counters.map((c) => {
          const opp = s.styles[c.vs];
          return (
            <Card key={c.vs} title={<span>Facing <span style={{ color: opp.color }}>{opp.name}</span></span>} subtitle="Your styles ranked by strength-adjusted points">
              <ol className="space-y-2">
                {c.ranking.map((r, i) => {
                  const st = s.styles[r.style];
                  const w = Math.min(Math.abs(r.adj_pts) / 0.8, 1) * 100;
                  return (
                    <li key={r.style} className="text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 truncate">
                          <span className="w-4 text-xs text-muted">{i + 1}</span>
                          <span className="h-2 w-2 flex-none rounded-full" style={{ background: st.color }} />
                          <span className="truncate">{st.name}</span>
                        </span>
                        <span className={`tabular-nums font-semibold ${r.adj_pts >= 0 ? "text-accent" : "text-bad"}`}>{signed(r.adj_pts)}</span>
                      </div>
                      <div className="ml-6 mt-1 h-1 rounded-full bg-panel2">
                        <div className={`h-1 rounded-full ${r.adj_pts >= 0 ? "bg-accent" : "bg-bad"}`} style={{ width: `${w}%` }} />
                      </div>
                      <div className="ml-6 mt-0.5 text-[11px] text-muted">{pct(r.win)} W · {pct(r.draw)} D · {pct(r.loss)} L · n={r.n}</div>
                    </li>
                  );
                })}
              </ol>
            </Card>
          );
        })}
      </div>

      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Style slayers: which teams beat which tactics</h2>
      <Card><StyleSlayers s={s} /></Card>

      <h2 className="font-display mb-4 mt-12 text-2xl font-bold">Formation vs formation</h2>
      <Card subtitle="Starting formations, strength-adjusted points edge (cells with ≥ 8 matches)">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-separate text-xs" style={{ borderSpacing: 3 }}>
            <thead>
              <tr>
                <th className="text-left font-normal text-muted">Ours ↓ / Theirs →</th>
                {forms.list.map((f) => <th key={f} className="font-semibold">{f.split("").join("-")}</th>)}
              </tr>
            </thead>
            <tbody>
              {forms.list.map((fa) => (
                <tr key={fa}>
                  <td className="font-semibold">{fa.split("").join("-")}</td>
                  {forms.list.map((fb) => {
                    const c = forms.matrix[fa]?.[fb];
                    if (!c) return <td key={fb} className="h-10 rounded-md bg-panel2 text-center text-muted">–</td>;
                    const t = Math.max(-1, Math.min(1, c.adj_pts / 0.4));
                    const bg = t >= 0 ? `rgba(198,244,50,${0.08 + t * 0.7})` : `rgba(251,113,133,${0.08 - t * 0.7})`;
                    return (
                      <td key={fb} className="h-10 rounded-md text-center tabular-nums" style={{ background: bg }} title={`${c.n} matches · ${c.ppg} ppg`}>
                        {signed(c.adj_pts)}<div className="text-[9px] text-text/50">n={c.n}</div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
