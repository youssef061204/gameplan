import { notFound } from "next/navigation";
import { Decision } from "@/components/decision/Decision";
import { scenarios } from "@/lib/decision/scenarios";
import { loadDecision } from "@/lib/decision/load";
export function generateStaticParams() {
  return scenarios.map((s) => ({ id: s.id }));
}
export default async function PlayPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const scenario = scenarios.find((s) => s.id === id);
  if (!scenario) notFound();
  return <Decision scenario={scenario} data={loadDecision(scenario)} />;
}
