import { getSummary } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { LiveLab } from "@/components/LiveLab";

export const metadata = { title: "Live Lab · GamePlan", description: "Replay any match with live AI tactical analysis, or analyse your own match video with in-browser player tracking." };

export default function LivePage() {
  const s = getSummary();
  return (
    <div>
      <PageHeader kicker="Live Lab" title="Watch a game the way an analyst does">
        Link a game from the database to replay it with live AI tactical analysis, or upload your own footage and let computer vision track both teams in real time.
      </PageHeader>
      <LiveLab s={s} />
    </div>
  );
}
