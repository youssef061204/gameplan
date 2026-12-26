import { getSummary } from "@/lib/data";
import { Card, PageHeader } from "@/components/ui";
import { DnaMap } from "@/components/DnaMap";

import { ScoutDirectory } from "@/components/ScoutDirectory";

export const metadata = { title: "Teams · GamePlan" };

export default function Teams() {
  const s = getSummary();
  return (
    <div>
      <PageHeader kicker="Scout" title="Find a team">
        Open a dossier for formations, pass patterns and a comparison with teams that play a similar way.
      </PageHeader>
      <ScoutDirectory teams={s.teams.map(({ id, name, comp, ppg, style_dist }) => ({ id, name, comp, ppg, style_dist }))} styles={s.styles.map(({ color, name }) => ({ color, name }))} />
      <Card className="mt-10" title="Tactical map"><DnaMap s={s} /></Card>
    </div>
  );
}
