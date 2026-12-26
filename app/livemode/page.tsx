import { LiveMode } from "@/components/touchline/LiveMode";
export const metadata = {
  title: "Match centre · GamePlan",
  description: "A synchronized 3D tactical reconstruction with pitch control, movement forecasts and pass simulation.",
};
export default function LiveModePage() {
  return <div className="gameplan-match-centre">
    <div className="match-centre-title"><h1>Match centre</h1><span>TRACKING & ANALYSIS</span></div>
    <LiveMode />
  </div>;
}
