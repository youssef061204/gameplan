import type { TeamDetail, Pattern } from "@/lib/types";

const GX = 12, GY = 8;

export function HeatLayer({ grid, color = "198,244,50" }: { grid: number[]; color?: string }) {
  const max = Math.max(...grid, 1);
  return (
    <g>
      {grid.map((v, i) => {
        const x = (i % GX) * (120 / GX);
        const y = Math.floor(i / GX) * (80 / GY);
        const a = Math.pow(v / max, 0.8) * 0.85;
        return <rect key={i} x={x} y={y} width={120 / GX} height={80 / GY} fill={`rgba(${color},${a.toFixed(3)})`} />;
      })}
    </g>
  );
}

const ABBR: Record<string, string> = {
  Goalkeeper: "GK", "Right Back": "RB", "Left Back": "LB", "Right Center Back": "RCB", "Left Center Back": "LCB",
  "Center Back": "CB", "Right Wing Back": "RWB", "Left Wing Back": "LWB", "Right Defensive Midfield": "RDM",
  "Left Defensive Midfield": "LDM", "Center Defensive Midfield": "CDM", "Right Center Midfield": "RCM",
  "Left Center Midfield": "LCM", "Center Midfield": "CM", "Right Midfield": "RM", "Left Midfield": "LM",
  "Right Wing": "RW", "Left Wing": "LW", "Right Attacking Midfield": "RAM", "Left Attacking Midfield": "LAM",
  "Center Attacking Midfield": "CAM", "Right Center Forward": "RCF", "Left Center Forward": "LCF",
  "Center Forward": "ST", "Secondary Striker": "SS",
};
export const abbr = (p: string) => ABBR[p] ?? p.split(" ").map((w) => w[0]).join("");

export function NetworkLayer({ net }: { net: TeamDetail["network"] }) {
  const pos = Object.fromEntries(net.nodes.map((n) => [n.pos, n]));
  const maxE = Math.max(...net.edges.map((e) => e.n), 1);
  const maxN = Math.max(...net.nodes.map((n) => n.n), 1);
  return (
    <g>
      {net.edges.map((e, i) => {
        const a = pos[e.a], b = pos[e.b];
        if (!a || !b) return null;
        const t = e.n / maxE;
        return (
          <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--accent)" strokeOpacity={0.15 + t * 0.7}
            strokeWidth={0.3 + t * 2.2} strokeLinecap="round" />
        );
      })}
      {net.nodes.map((n) => {
        const r = 1.8 + Math.sqrt(n.n / maxN) * 2.6;
        return (
          <g key={n.pos}>
            <circle cx={n.x} cy={n.y} r={r} fill="var(--bg)" stroke="var(--accent)" strokeWidth={0.5} />
            <text x={n.x} y={n.y + 0.9} textAnchor="middle" fontSize={2.3} fontWeight={700} fill="var(--text)">{abbr(n.pos)}</text>
          </g>
        );
      })}
    </g>
  );
}

export function ShotLayer({ shots }: { shots: TeamDetail["shots"] }) {
  return (
    <g>
      {shots.filter((s) => s[3] === 0).map((s, i) => (
        <circle key={`m${i}`} cx={s[0]} cy={s[1]} r={0.5 + Math.sqrt(s[2]) * 3} fill="rgba(148,163,184,.18)" stroke="rgba(148,163,184,.5)" strokeWidth={0.15} />
      ))}
      {shots.filter((s) => s[3] === 1).map((s, i) => (
        <circle key={`g${i}`} cx={s[0]} cy={s[1]} r={0.5 + Math.sqrt(s[2]) * 3} fill="var(--accent)" fillOpacity={0.85} stroke="var(--bg)" strokeWidth={0.2} />
      ))}
    </g>
  );
}

export function PatternLayer({ pattern, color = "var(--accent)", showExample = true, id }: { pattern: Pattern; color?: string; showExample?: boolean; id: string }) {
  const d = pattern.path.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join(" ");
  const ex = pattern.example.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join(" ");
  const end = pattern.path[pattern.path.length - 1];
  return (
    <g>
      <defs>
        <marker id={`arr-${id}`} viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill={color} />
        </marker>
      </defs>
      {showExample && <path d={ex} fill="none" stroke="var(--text)" strokeOpacity={0.35} strokeWidth={0.35} strokeDasharray="1 1" />}
      <path d={d} fill="none" stroke={color} strokeWidth={1.1} strokeLinejoin="round" strokeLinecap="round" markerEnd={`url(#arr-${id})`} className="draw-path" />
      <circle cx={pattern.path[0][0]} cy={pattern.path[0][1]} r={1.3} fill={color} />
      <circle cx={end[0]} cy={end[1]} r={1.6} fill="none" stroke={color} strokeWidth={0.4} />
    </g>
  );
}
