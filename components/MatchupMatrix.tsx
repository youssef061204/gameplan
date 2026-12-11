"use client";
import { useState } from "react";
import Link from "next/link";
import type { Summary } from "@/lib/types";

type Metric = "adj_pts" | "ppg" | "win" | "adj_xgd";
const METRICS: { key: Metric; label: string; diverging: boolean }[] = [
  { key: "adj_pts", label: "Strength-adjusted pts", diverging: true },
  { key: "adj_xgd", label: "Strength-adjusted xG diff", diverging: true },
  { key: "ppg", label: "Raw points / match", diverging: false },
  { key: "win", label: "Win %", diverging: false },
];

function color(v: number, diverging: boolean, lo: number, hi: number) {
  if (diverging) {
    const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
    const t = Math.max(-1, Math.min(1, v / m));
    return t >= 0 ? `rgba(198,244,50,${(0.08 + t * 0.75).toFixed(3)})` : `rgba(251,113,133,${(0.08 - t * 0.75).toFixed(3)})`;
  }
  const t = (v - lo) / (hi - lo || 1);
  return `rgba(34,211,238,${(0.08 + t * 0.75).toFixed(3)})`;
}

export function MatchupMatrix({ s }: { s: Summary }) {
  const [metric, setMetric] = useState<Metric>("adj_pts");
  const [hover, setHover] = useState<[number, number] | null>([0, 6]);
  const m = METRICS.find((x) => x.key === metric)!;
  const vals = s.matrix.flat().filter((c) => "win" in c).map((c) => (c as unknown as Record<Metric, number>)[metric]);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const hc = hover ? s.matrix[hover[0]][hover[1]] : null;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_20rem]">
      <div className="min-w-0">
        <div className="mb-4 flex flex-wrap gap-2">
          {METRICS.map((x) => (
            <button key={x.key} onClick={() => setMetric(x.key)}
              className={`rounded-lg border px-3 py-1.5 text-xs transition ${metric === x.key ? "border-accent bg-accent text-bg font-semibold" : "border-line text-muted hover:text-text"}`}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto pr-10 pt-2">
          <table className="w-full min-w-[640px] border-separate" style={{ borderSpacing: 3 }}>
            <thead>
              <tr>
                <th className="w-44 text-left align-bottom text-[11px] font-normal text-muted">Your style ↓ &nbsp; vs &nbsp; Opponent →</th>
                {s.styles.map((st) => (
                  <th key={st.id} className="h-28 align-bottom">
                    <div className="mx-auto w-6 origin-bottom-left translate-x-3 -rotate-45 whitespace-nowrap text-left text-[11px] font-medium" style={{ color: st.color }}>{st.name}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.matrix.map((row, a) => (
                <tr key={a}>
                  <td className="pr-2 text-xs font-medium"><span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: s.styles[a].color }} />{s.styles[a].name}</td>
                  {row.map((c, b) => {
                    const v = "win" in c ? (c as unknown as Record<Metric, number>)[metric] : null;
                    const active = hover && hover[0] === a && hover[1] === b;
                    return (
                      <td key={b} onMouseEnter={() => setHover([a, b])} onFocus={() => setHover([a, b])} tabIndex={0}
                        className={`h-12 cursor-pointer rounded-md text-center text-xs tabular-nums transition ${active ? "ring-2 ring-accent" : ""}`}
                        style={{ background: v === null ? "var(--panel2)" : color(v, m.diverging, lo, hi), opacity: c.n < 10 ? 0.35 : 1 }}>
                        {v === null ? "–" : metric === "win" ? `${(v * 100).toFixed(0)}%` : (v > 0 && m.diverging ? "+" : "") + v.toFixed(2)}
                        <div className="text-[9px] text-text/50">n={c.n}</div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted">
          Strength-adjusted values subtract what Elo (points) or season xG difference (xG) would predict, so a cell shows the tactical edge itself, not the fact that good teams win.
          Small samples are shrunk toward zero (k=15), and faded cells have fewer than 10 matches. Some pairs never happen: two possession-dominant styles can&apos;t both have the ball.
        </p>
      </div>
      <aside className="rounded-2xl border border-line bg-panel2 p-4 xl:sticky xl:top-20 self-start">
        {hover && hc && "win" in hc ? (
          <div>
            <div className="text-xs uppercase tracking-widest text-muted">Matchup detail</div>
            <div className="mt-2 font-display text-lg font-semibold" style={{ color: s.styles[hover[0]].color }}>{s.styles[hover[0]].name}</div>
            <div className="text-xs text-muted">vs</div>
            <div className="font-display text-lg font-semibold" style={{ color: s.styles[hover[1]].color }}>{s.styles[hover[1]].name}</div>
            <div className="mt-4 flex h-3 overflow-hidden rounded-full">
              <div style={{ width: `${hc.win * 100}%` }} className="bg-accent" />
              <div style={{ width: `${hc.draw * 100}%` }} className="bg-[color:var(--muted)]" />
              <div style={{ width: `${hc.loss * 100}%` }} className="bg-bad" />
            </div>
            <div className="mt-1 flex justify-between text-[11px] text-muted"><span>W {(hc.win * 100).toFixed(0)}%</span><span>D {(hc.draw * 100).toFixed(0)}%</span><span>L {(hc.loss * 100).toFixed(0)}%</span></div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-[11px] text-muted">Matches</dt><dd className="font-semibold tabular-nums">{hc.n}</dd></div>
              <div><dt className="text-[11px] text-muted">Points / match</dt><dd className="font-semibold tabular-nums">{hc.ppg.toFixed(2)}</dd></div>
              <div><dt className="text-[11px] text-muted">Adj. points edge</dt><dd className={`font-semibold tabular-nums ${hc.adj_pts >= 0 ? "text-accent" : "text-bad"}`}>{hc.adj_pts >= 0 ? "+" : ""}{hc.adj_pts.toFixed(2)} <span className="text-[10px] text-muted">± {hc.se_pts.toFixed(2)}</span></dd></div>
              <div><dt className="text-[11px] text-muted">xG difference</dt><dd className="font-semibold tabular-nums">{hc.xgd >= 0 ? "+" : ""}{hc.xgd.toFixed(2)}</dd></div>
            </dl>
            <Link href="/gameplan" className="mt-5 block rounded-lg border border-line px-3 py-2 text-center text-xs hover:border-accent">Apply to a real fixture →</Link>
          </div>
        ) : <p className="text-sm text-muted">Hover a cell</p>}
      </aside>
    </div>
  );
}

export function StyleSlayers({ s }: { s: Summary }) {
  const [vs, setVs] = useState(s.styles.length - 1);
  const data = s.slayers[vs];
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        {s.styles.map((st) => (
          <button key={st.id} onClick={() => setVs(st.id)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${vs === st.id ? "border-accent text-text" : "border-line text-muted hover:text-text"}`}>
            <span className="h-2 w-2 rounded-full" style={{ background: st.color }} />{st.name}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div>
          <div className="mb-2 text-xs uppercase tracking-widest text-accent">Thrives against it</div>
          <ol className="space-y-1.5">
            {data.best.filter((t) => t.adj_pts > 0).map((t, i) => (
              <li key={t.team} className="flex items-center gap-3 text-sm">
                <span className="w-5 text-right text-xs text-muted tabular-nums">{i + 1}</span>
                <Link href={`/teams/${t.team}`} className="flex-1 hover:text-accent">{t.name}</Link>
                <span className="text-xs text-muted tabular-nums">{t.ppg.toFixed(2)} ppg · n={t.n}</span>
                <span className="w-14 text-right font-semibold tabular-nums text-accent">+{t.adj_pts.toFixed(2)}</span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <div className="mb-2 text-xs uppercase tracking-widest text-bad">Struggles against it</div>
          <ol className="space-y-1.5">
            {data.worst.filter((t) => t.adj_pts < 0).map((t) => (
              <li key={t.team} className="flex items-center gap-3 text-sm">
                <Link href={`/teams/${t.team}`} className="flex-1 hover:text-accent">{t.name}</Link>
                <span className="text-xs text-muted tabular-nums">{t.ppg.toFixed(2)} ppg · n={t.n}</span>
                <span className="w-14 text-right font-semibold tabular-nums text-bad">−{Math.abs(t.adj_pts).toFixed(2)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
