import { Decision } from "@/components/decision/Decision";
import { scenarios } from "@/lib/decision/scenarios";
import { loadDecision } from "@/lib/decision/load";
export default function Home() {
  return <Decision scenario={scenarios[0]} data={loadDecision(scenarios[0])} />;
}
