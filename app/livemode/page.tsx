import { LiveMode } from "@/components/touchline/LiveMode";

export const metadata = {
  title: "Live Mode · GamePlan",
  description: "Track a football match live: a synchronized 3D digital twin, pitch control, trained forecasts, counterfactual simulation and a grounded tactical analyst.",
};

export default function LiveModePage() {
  return (
    <div className="pt-4">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Live Mode · Touchline engine</p>
          <h1 className="font-display mt-1 text-3xl font-bold tracking-tight sm:text-4xl">The match, rebuilt as it happens</h1>
        </div>
        <p className="max-w-xl text-sm text-muted">Every frame is tracked, reconstructed on a metric pitch and analysed the moment it arrives. Pause and rewind like live TV while the feed keeps running.</p>
      </div>
      <LiveMode />
    </div>
  );
}
