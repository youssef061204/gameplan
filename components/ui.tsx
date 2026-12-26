import Link from "next/link";
import type { ReactNode } from "react";
import type { Style } from "@/lib/types";

export function StyleChip({ style, small = false }: { style: Style; small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border border-line bg-panel2 ${small ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"} font-medium whitespace-nowrap`}>
      <span className="h-2 w-2 rounded-full" style={{ background: style.color }} />
      {style.name}
    </span>
  );
}

export function Card({ children, className = "", title, subtitle, right }: { children: ReactNode; className?: string; title?: ReactNode; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <section className={`rounded-2xl border border-line bg-panel p-5 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            {title && <h3 className="font-display text-base font-semibold tracking-tight">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
          </div>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ kicker, title, children }: { kicker: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-8 mt-2">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{kicker}</p>
      <h1 className="font-display mt-2 text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
      {children && <div className="mt-3 max-w-3xl text-muted">{children}</div>}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-panel2 px-4 py-3">
      <div className="text-[11px] uppercase tracking-widest text-muted">{label}</div>
      <div className="font-display mt-1 text-2xl font-bold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </div>
  );
}

export function TeamLink({ id, name }: { id: number; name: string }) {
  return <Link href={`/teams/${id}`} className="hover:text-accent underline-offset-4 hover:underline">{name}</Link>;
}

export const signed = (v: number, d = 2) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}`;
export const pct = (v: number, d = 0) => `${(v * 100).toFixed(d)}%`;

export function StyleBar({ dist, styles, height = 10 }: { dist: number[]; styles: Pick<Style, "color" | "name">[]; height?: number }) {
  const tot = dist.reduce((s, v) => s + v, 0) || 1;
  return (
    <div className="flex w-full overflow-hidden rounded-full bg-panel2" style={{ height }}>
      {dist.map((v, i) => v > 0 && (
        <div key={i} title={`${styles[i].name}: ${v} matches`} style={{ width: `${(v / tot) * 100}%`, background: styles[i].color }} />
      ))}
    </div>
  );
}
