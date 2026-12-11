export function Radar({ axes, series, size = 300 }: { axes: string[]; series: { values: number[]; color: string; label?: string }[]; size?: number }) {
  const c = 150, R = 105, n = axes.length;
  const pt = (i: number, v: number) => {
    const a = (Math.PI * 2 * i) / n - Math.PI / 2;
    return [c + Math.cos(a) * R * (v / 100), c + Math.sin(a) * R * (v / 100)];
  };
  return (
    <svg viewBox="0 0 300 300" width="100%" style={{ maxWidth: size }} className="mx-auto block" role="img" aria-label="Tactical fingerprint radar">
      {[25, 50, 75, 100].map((r) => (
        <polygon key={r} points={axes.map((_, i) => pt(i, r).join(",")).join(" ")} fill="none" stroke="var(--grid)" strokeWidth={1} />
      ))}
      {axes.map((a, i) => {
        const [x, y] = pt(i, 100);
        const [lx, ly] = pt(i, 122);
        return (
          <g key={a}>
            <line x1={c} y1={c} x2={x} y2={y} stroke="var(--grid)" />
            <text x={lx} y={ly} fontSize={9.5} textAnchor="middle" dominantBaseline="middle" fill="var(--muted)">{a}</text>
          </g>
        );
      })}
      {series.map((s, si) => (
        <g key={si}>
          <polygon points={s.values.map((v, i) => pt(i, Math.max(v, 3)).join(",")).join(" ")} fill={s.color} fillOpacity={0.18} stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
          {s.values.map((v, i) => {
            const [x, y] = pt(i, Math.max(v, 3));
            return <circle key={i} cx={x} cy={y} r={2.5} fill={s.color} />;
          })}
        </g>
      ))}
    </svg>
  );
}
