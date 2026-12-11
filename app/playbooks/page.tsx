import { getSummary, getTeam } from "@/lib/data";
import { Card, PageHeader, TeamLink, pct } from "@/components/ui";
import { AttackArrow, Pitch } from "@/components/Pitch";
import { PatternLayer } from "@/components/PitchLayers";

export const metadata = { title: "Playbooks · GamePlan" };

export default function Playbooks() {
  const s = getSummary();
  // top teams per pattern by usage lift (min 10 shots)
  const teams = s.teams.map((t) => getTeam(t.id)!).filter(Boolean);
  const leaders = s.patterns.map((p) =>
    teams
      .map((t) => ({ id: t.id, name: t.name, ...t.playbook[p.id] }))
      .filter((x) => x.count >= 10)
      .sort((a, b) => b.lift - a.lift)
      .slice(0, 3),
  );
  const ordered = [...s.patterns].sort((a, b) => b.xg_per_shot - a.xg_per_shot);
  const maxXg = ordered[0].xg_per_shot;

  return (
    <div>
      <PageHeader kicker="Pattern mining" title="The attacking playbook of European football">
        Every possession that ended in a shot ({s.meta.chains.toLocaleString()} of them) is traced as a path across the pitch. The path is resampled along its length and clustered, and {s.patterns.length} recurring attacking patterns emerge.
        The solid line is the average route; the dotted line is a real example from a match.
      </PageHeader>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {ordered.map((p, i) => (
          <Card key={p.id} title={p.name} subtitle={`${p.count.toLocaleString()} shots · ${p.xg_per_shot.toFixed(3)} xG/shot · ${pct(p.goal_rate, 1)} scored`}>
            <Pitch><PatternLayer pattern={p} id={`pb${p.id}`} color={i < 3 ? "var(--accent)" : "var(--accent2)"} /></Pitch>
            <div className="mt-3 h-1.5 rounded-full bg-panel2"><div className="h-1.5 rounded-full bg-accent" style={{ width: `${(p.xg_per_shot / maxXg) * 100}%` }} /></div>
            <div className="mt-3 flex flex-wrap gap-1">
              {Object.entries(p.play_patterns).slice(0, 3).map(([k, v]) => (
                <span key={k} className="rounded-md bg-panel2 px-1.5 py-0.5 text-[11px] text-muted">{k.replace("From ", "")} {Math.round((v / p.count) * 100)}%</span>
              ))}
            </div>
            <div className="mt-3 text-xs text-muted">
              Specialists:{" "}
              {leaders[p.id].map((l, j) => (
                <span key={l.id}>{j > 0 && ", "}<TeamLink id={l.id} name={l.name} /> ({l.lift.toFixed(1)}×)</span>
              ))}
            </div>
          </Card>
        ))}
      </div>
      <AttackArrow />
    </div>
  );
}
