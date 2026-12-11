"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Summary } from "@/lib/types";

export function DnaMap({ s, highlight }: { s: Summary; highlight?: number }) {
  const router = useRouter();
  const [hover, setHover] = useState<number | null>(null);
  const [comp, setComp] = useState<string>("All");
  const comps = useMemo(() => ["All", ...new Set(s.teams.map((t) => t.comp))], [s.teams]);
  const xs = s.teams.map((t) => t.pca[0]), ys = s.teams.map((t) => t.pca[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const W = 800, H = 480, P = 40;
  const sx = (v: number) => P + ((v - x0) / (x1 - x0)) * (W - 2 * P);
  const sy = (v: number) => H - P - ((v - y0) / (y1 - y0)) * (H - 2 * P);
  const ht = s.teams.find((t) => t.id === hover);
  const L = s.pca.loadings;
  const axisName = (i: number, sign: number) => L[i].filter((l) => Math.sign(l.w) === sign).slice(0, 2).map((l) => l.feature).join(" + ") || "—";

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {comps.map((c) => (
          <button key={c} onClick={() => setComp(c)} className={`rounded-lg border px-2.5 py-1 text-xs ${comp === c ? "border-accent text-text" : "border-line text-muted"}`}>{c}</button>
        ))}
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-xl border border-line bg-panel2" role="img" aria-label="Tactical DNA map of teams">
          <line x1={P} y1={H / 2} x2={W - P} y2={H / 2} stroke="var(--grid)" strokeDasharray="4 4" />
          <line x1={W / 2} y1={P} x2={W / 2} y2={H - P} stroke="var(--grid)" strokeDasharray="4 4" />
          <text x={W - P} y={H / 2 - 8} textAnchor="end" fontSize={11} fill="var(--muted)">{axisName(0, 1)} →</text>
          <text x={P} y={H / 2 - 8} fontSize={11} fill="var(--muted)">← {axisName(0, -1)}</text>
          <text x={W / 2 + 8} y={P - 10} fontSize={11} fill="var(--muted)">↑ {axisName(1, 1)}</text>
          <text x={W / 2 + 8} y={H - P + 22} fontSize={11} fill="var(--muted)">↓ {axisName(1, -1)}</text>
          {s.teams.map((t) => {
            const dim = comp !== "All" && t.comp !== comp;
            const hl = t.id === highlight || t.id === hover;
            const st = s.styles[t.primary_style];
            return (
              <g key={t.id} onMouseEnter={() => setHover(t.id)} onMouseLeave={() => setHover(null)} onClick={() => router.push(`/teams/${t.id}`)} className="cursor-pointer">
                <circle cx={sx(t.pca[0])} cy={sy(t.pca[1])} r={hl ? 9 : 4 + t.ppg * 2} fill={st.color} fillOpacity={dim ? 0.08 : hl ? 1 : 0.75} stroke={hl ? "var(--text)" : "none"} strokeWidth={2} />
                {(hl || (!dim && t.ppg >= 2.1)) && (
                  <text x={sx(t.pca[0]) + 10} y={sy(t.pca[1]) + 4} fontSize={12} fontWeight={600} fill="var(--text)">{t.name}</text>
                )}
              </g>
            );
          })}
        </svg>
        {ht && (
          <div className="pointer-events-none absolute right-3 top-3 rounded-xl border border-line bg-bg/90 p-3 text-xs backdrop-blur">
            <div className="font-semibold text-sm">{ht.name}</div>
            <div className="text-muted">{ht.comp} · {ht.ppg} ppg · {ht.formation?.split("").join("-")}</div>
            <div className="mt-1" style={{ color: s.styles[ht.primary_style].color }}>{s.styles[ht.primary_style].name}</div>
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-muted">
        {s.styles.map((st) => <span key={st.id} className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: st.color }} />{st.name}</span>)}
        <span>· dot size = points per match</span>
      </div>
    </div>
  );
}
