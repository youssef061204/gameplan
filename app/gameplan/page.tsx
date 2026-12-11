import { getSummary } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { GamePlanner } from "@/components/GamePlanner";

export const metadata = { title: "GamePlan AI · Game plan generator" };

export default function GamePlanPage() {
  const s = getSummary();
  return (
    <div>
      <PageHeader kicker="GamePlan AI" title="Build a game plan against anyone">
        Pick a fixture. GamePlan simulates every tactical style you could play against the opponent&apos;s real style mix, recommends the plan with the most expected points, and writes a scouting brief from their tactical fingerprint, signature moves and defensive weak spots.
      </PageHeader>
      <GamePlanner s={s} />
    </div>
  );
}
