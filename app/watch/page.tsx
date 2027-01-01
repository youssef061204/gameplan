import { WatchReport } from "@/components/WatchReport";
import { PageHeader } from "@/components/ui";
import results from "@/pipeline/touchline/results/watch.json";

export const metadata = {
  title: "Match report from GPS watches · GamePlan",
  description: "Turn your players' GPS watch files into a match report: distance, sprints, heatmaps and who faded. Free, and the files stay on your computer.",
};

const metres = (v: number) => Math.round(v).toLocaleString("en");

export default function WatchPage() {
  const { smoothed, smoothedPoor, added, addedPoor, place } = results;
  const rows = [
    ["Distance", `${metres(smoothed.distance.real)} m`, `${metres(smoothed.distance.error)} m`, `${metres(smoothedPoor.distance.error)} m`, `${metres(added.distance.error)} m / ${metres(addedPoor.distance.error)} m`],
    ["High-speed running", `${metres(smoothed.highSpeed.real)} m`, `${metres(smoothed.highSpeed.error)} m`, `${metres(smoothedPoor.highSpeed.error)} m`, `${metres(added.highSpeed.error)} m / ${metres(addedPoor.highSpeed.error)} m`],
    ["Sprints", ...[smoothed.sprints.real, smoothed.sprints.error, smoothedPoor.sprints.error].map((v) => v.toFixed(1)), `${added.sprints.error.toFixed(1)} / ${addedPoor.sprints.error.toFixed(1)}`],
    ["Top speed", ...[smoothed.topSpeed.real, smoothed.topSpeed.error, smoothedPoor.topSpeed.error].map((v) => `${(v * 3.6).toFixed(1)} km/h`), `${(added.topSpeed.error * 3.6).toFixed(1)} / ${(addedPoor.topSpeed.error * 3.6).toFixed(1)} km/h`],
  ];
  return (
    <div className="watch-page">
      <PageHeader kicker="For coaches" title="Match report from GPS watches">
        If your players wear running watches, you don’t need GPS vests to see how far each one ran, where they played and who faded. Add one file per player.
      </PageHeader>
      <WatchReport />
      <section className="watch-accuracy">
        <h2>How accurate is it?</h2>
        <p>
          Tested on {results.players} players from a professional match tracked by cameras ten times a second. Each player got a simulated watch: one position a second, drifting by about 2 m with good signal and 5 m with poor signal. The smoothing was tuned on two other matches with the same kind of simulated error. No real watch has been tested against cameras yet, so expect real errors to differ.
        </p>
        <div className="watch-scroll" role="region" aria-label="Accuracy" tabIndex={0}>
          <table>
            <thead>
              <tr><th scope="col">Per player</th><th scope="col">True average</th><th scope="col">Typical error, good signal</th><th scope="col">Typical error, poor signal</th><th scope="col">Just adding up positions (good / poor)</th></tr>
            </thead>
            <tbody>
              {rows.map(([name, ...cells]) => <tr key={name}><th scope="row">{name}</th>{cells.map((c, i) => <td key={i}>{c}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
        <ul>
          <li>High-speed running reads about {Math.round((-smoothed.highSpeed.bias / smoothed.highSpeed.real) * 100)}% low for everyone, because one position a second blurs short bursts. Compare players and matches with each other, not with figures from a vest.</li>
          <li>Top speed is a rough guide only.</li>
          <li>Average positions were within {place.mean.toFixed(1)} m on average, {place.worst.toFixed(1)} m at worst.</li>
          <li>The sprint count was corrected after a first run on this match counted twice as many as there were.</li>
        </ul>
      </section>
    </div>
  );
}
