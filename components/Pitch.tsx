import type { ReactNode } from "react";

/** StatsBomb coordinate pitch (120 x 80), attacking left → right. */
export function Pitch({ children, className = "", half = false }: { children?: ReactNode; className?: string; half?: boolean }) {
  const vb = half ? "58 -2 64 84" : "-2 -2 124 84";
  const line = { fill: "none", stroke: "var(--pitch-line)", strokeWidth: 0.35 } as const;
  return (
    <svg viewBox={vb} className={`w-full h-auto block ${className}`} role="img" aria-label="Football pitch">
      <rect x={-2} y={-2} width={124} height={84} fill="var(--pitch)" rx={1.5} />
      {Array.from({ length: 6 }).map((_, i) => (
        <rect key={i} x={i * 20} y={0} width={10} height={80} fill="var(--pitch-stripe)" />
      ))}
      <rect x={0} y={0} width={120} height={80} {...line} />
      <line x1={60} y1={0} x2={60} y2={80} {...line} />
      <circle cx={60} cy={40} r={10} {...line} />
      <circle cx={60} cy={40} r={0.5} fill="var(--pitch-line)" />
      <rect x={0} y={18} width={18} height={44} {...line} />
      <rect x={102} y={18} width={18} height={44} {...line} />
      <rect x={0} y={30} width={6} height={20} {...line} />
      <rect x={114} y={30} width={6} height={20} {...line} />
      <circle cx={12} cy={40} r={0.5} fill="var(--pitch-line)" />
      <circle cx={108} cy={40} r={0.5} fill="var(--pitch-line)" />
      <path d="M18 32.7 A10 10 0 0 1 18 47.3" {...line} />
      <path d="M102 32.7 A10 10 0 0 0 102 47.3" {...line} />
      <rect x={-1.5} y={36} width={1.5} height={8} {...line} />
      <rect x={120} y={36} width={1.5} height={8} {...line} />
      {children}
    </svg>
  );
}

export function AttackArrow() {
  return (
    <div className="flex items-center gap-2 text-[11px] uppercase tracking-widest text-muted mt-2">
      <span>Attacking direction</span>
      <svg width="40" height="8" viewBox="0 0 40 8" aria-hidden><path d="M0 4h36M32 1l4 3-4 3" stroke="currentColor" fill="none" /></svg>
    </div>
  );
}
