import Link from "next/link";
import { getSummary } from "@/lib/data";
import { Card, PageHeader, StyleBar } from "@/components/ui";
import { DnaMap } from "@/components/DnaMap";

export const metadata = { title: "Teams · GamePlan" };

export default function Teams() {
  const s = getSummary();
  const comps = [...new Set(s.teams.map((t) => t.comp))].sort();
  return (
    <div>
      <PageHeader kicker="Tactical DNA" title="Every team, mapped by how they play">
        Each team&apos;s average tactical fingerprint is projected into 2D with PCA ({(s.pca.explained.reduce((a, b) => a + b, 0) * 100).toFixed(0)}% of variance explained). Teams that sit close together play alike. Click any dot to open that team&apos;s dossier.
      </PageHeader>
      <Card className="mb-10"><DnaMap s={s} /></Card>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {comps.map((c) => (
          <Card key={c} title={c} subtitle="Sorted by points per match">
            <ul className="divide-y divide-line">
              {s.teams.filter((t) => t.comp === c).sort((a, b) => b.ppg - a.ppg).map((t) => (
                <li key={t.id}>
                  <Link href={`/teams/${t.id}`} className="grid grid-cols-[1fr_5rem_7rem] items-center gap-3 py-2 text-sm hover:text-accent">
                    <span className="truncate">{t.name}</span>
                    <span className="text-right text-xs tabular-nums text-muted">{t.ppg.toFixed(2)} ppg</span>
                    <StyleBar dist={t.style_dist} styles={s.styles} height={8} />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
