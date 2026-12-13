"use client";
import { useEffect, useRef } from "react";
import type { LiveEngine } from "@/lib/touchline/engine";
import type { Agent, GameFrame } from "@/lib/touchline/schema";
import type { Forecast, PassOption, PCGrid } from "@/lib/touchline/models";
import type { SimResult } from "@/lib/touchline/simulate";

export type PitchLayers = {
  control?: boolean; options?: boolean; forecast?: boolean; lines?: boolean; hulls?: boolean; network?: boolean; trails?: boolean; overloads?: boolean; gaps?: boolean; heat?: number[] | null;
};

type Props = {
  engine: LiveEngine;
  frame: GameFrame | null;
  agents?: Agent[]; //            override (what-if state)
  layers: PitchLayers;
  pc?: PCGrid | null;
  options?: PassOption[];
  forecasts?: Forecast[];
  sim?: SimResult | null;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  onDrag?: (id: string, x: number, y: number) => void;
  draggable?: boolean;
  className?: string;
};

const L = 105, W = 68, PAD = 3;

export function TacticalPitch({ engine, frame, agents, layers, pc, options = [], forecasts = [], sim, selected, onSelect, onDrag, draggable, className = "" }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<string | null>(null);
  const geom = useRef({ s: 1, ox: 0, oy: 0 });

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth, h = Math.round(w * ((W + PAD * 2) / (L + PAD * 2)));
    c.width = w * dpr; c.height = h * dpr; c.style.height = `${h}px`;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const s = w / (L + PAD * 2);
    geom.current = { s, ox: PAD * s, oy: PAD * s };
    const X = (x: number) => (x + L / 2 + PAD) * s, Y = (y: number) => (y + W / 2 + PAD) * s;
    g.fillStyle = "#0a1912"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 12; i++) if (i % 2) { g.fillStyle = "rgba(255,255,255,0.018)"; g.fillRect(X(-L / 2 + (i * L) / 12), Y(-W / 2), (L / 12) * s, W * s); }
    const info = engine.info;
    const hc = info.teams.home.color, ac = info.teams.away.color;

    if (layers.heat) {
      const mx = Math.max(1, ...layers.heat);
      const nx = 21, ny = 14;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const v = layers.heat[j * nx + i] / mx;
        if (v <= 0) continue;
        g.fillStyle = `rgba(198,244,50,${Math.min(0.85, v * 0.9)})`;
        g.fillRect(X(-L / 2 + (i * L) / nx), Y(-W / 2 + (j * W) / ny), (L / nx) * s + 0.5, (W / ny) * s + 0.5);
      }
    }
    if (layers.control && pc) {
      // draw the grid into a tiny canvas and let the browser smooth it when scaling up
      const off = document.createElement("canvas");
      off.width = pc.nx; off.height = pc.ny;
      const og = off.getContext("2d")!;
      const im = og.createImageData(pc.nx, pc.ny);
      const rgbOf = (c: string) => { const v = c.replace("#", ""); return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]; };
      const H_ = rgbOf(hc), A_ = rgbOf(ac);
      for (let k = 0; k < pc.nx * pc.ny; k++) {
        const p = pc.home[k], a = Math.abs(p - 0.5) * 2, c = p >= 0.5 ? H_ : A_;
        im.data[k * 4] = c[0]; im.data[k * 4 + 1] = c[1]; im.data[k * 4 + 2] = c[2]; im.data[k * 4 + 3] = (0.08 + a * 0.45) * 255;
      }
      og.putImageData(im, 0, 0);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(off, X(-L / 2), Y(-W / 2), L * s, W * s);
    }
    // lines
    g.strokeStyle = "rgba(232,238,245,0.35)"; g.lineWidth = 1.2;
    g.strokeRect(X(-L / 2), Y(-W / 2), L * s, W * s);
    g.beginPath(); g.moveTo(X(0), Y(-W / 2)); g.lineTo(X(0), Y(W / 2)); g.stroke();
    g.beginPath(); g.arc(X(0), Y(0), 9.15 * s, 0, Math.PI * 2); g.stroke();
    for (const sd of [-1, 1]) {
      const gx = (sd * L) / 2;
      g.strokeRect(Math.min(X(gx), X(gx - sd * 16.5)), Y(-20.16), 16.5 * s, 40.32 * s);
      g.strokeRect(Math.min(X(gx), X(gx - sd * 5.5)), Y(-9.16), 5.5 * s, 18.32 * s);
      g.strokeRect(Math.min(X(gx), X(gx + sd * 1.5)), Y(-3.66), 1.5 * s, 7.32 * s);
    }
    if (!frame) return;
    const ag = agents ?? frame.agents;
    const teamCol = (t: string) => (t === "home" ? hc : t === "away" ? ac : t === "referee" ? "#111827" : "#9ca3af");

    if (layers.overloads) {
      const grid = engine.overloads({ ...frame, agents: ag });
      grid.forEach((cell, k) => {
        const cx = k % 3, cy = Math.floor(k / 3);
        const d = cell.home - cell.away;
        if (d === 0) return;
        g.fillStyle = hex(d > 0 ? hc : ac, Math.min(0.28, Math.abs(d) * 0.07));
        g.fillRect(X(-L / 2 + (cx * L) / 3), Y(-W / 2 + (cy * W) / 3), (L / 3) * s, (W / 3) * s);
        g.fillStyle = "rgba(232,238,245,0.7)"; g.font = `600 ${Math.max(10, s * 2.6)}px system-ui, -apple-system, Segoe UI, sans-serif`;
        g.fillText(`${cell.home} v ${cell.away}`, X(-L / 2 + (cx * L) / 3) + 6, Y(-W / 2 + (cy * W) / 3) + s * 3.6);
      });
    }
    if (layers.hulls) {
      for (const team of ["home", "away"] as const) {
        const pts = ag.filter((a) => a.team === team && a.id !== info.goalkeepers?.[team]).map((a) => [a.x, a.y] as [number, number]);
        const hull = convexHull(pts);
        if (hull.length < 3) continue;
        g.beginPath();
        hull.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
        g.closePath();
        g.fillStyle = hex(team === "home" ? hc : ac, 0.08); g.fill();
        g.strokeStyle = hex(team === "home" ? hc : ac, 0.5); g.setLineDash([4, 4]); g.stroke(); g.setLineDash([]);
      }
    }
    if (layers.lines) {
      const sh = engine.shapes({ ...frame, agents: ag });
      for (const team of ["home", "away"] as const) {
        const sv = sh[team];
        if (!sv || sv.lineHeight === null) continue;
        const dir = engine.attackDir(team, frame.period);
        const x = (sv.lineHeight - L / 2) * dir;
        g.strokeStyle = hex(team === "home" ? hc : ac, 0.9); g.lineWidth = 1.5; g.setLineDash([6, 5]);
        g.beginPath(); g.moveTo(X(x), Y(-W / 2)); g.lineTo(X(x), Y(W / 2)); g.stroke(); g.setLineDash([]);
        g.fillStyle = hex(team === "home" ? hc : ac, 0.95); g.font = `600 ${Math.max(10, s * 2.2)}px system-ui, -apple-system, Segoe UI, sans-serif`;
        g.fillText(`line ${sv.lineHeight.toFixed(0)} m`, X(x) + 4, Y(team === "home" ? -W / 2 + 3 : W / 2 - 1.5));
      }
    }
    if (layers.gaps) {
      // largest empty circles among the defending team's outfield players (Delaunay-free brute force on a grid)
      const def = frame.possession.team === "home" ? "away" : "home";
      const dpts = ag.filter((a) => a.team === def && a.id !== info.goalkeepers?.[def]).map((a) => [a.x, a.y]);
      const allPts = ag.map((a) => [a.x, a.y]);
      if (dpts.length >= 6) {
        const minx = Math.min(...dpts.map((p) => p[0])), maxx = Math.max(...dpts.map((p) => p[0]));
        const miny = Math.min(...dpts.map((p) => p[1])), maxy = Math.max(...dpts.map((p) => p[1]));
        const cand: { x: number; y: number; r: number }[] = [];
        for (let x = minx; x <= maxx; x += 1.5) for (let y = miny; y <= maxy; y += 1.5) {
          // bounded by the nearest player and by the touchlines / goal lines
          let r = Math.min(W / 2 - Math.abs(y), L / 2 - Math.abs(x));
          for (const p of allPts) r = Math.min(r, Math.hypot(p[0] - x, p[1] - y));
          cand.push({ x, y, r });
        }
        cand.sort((a, b) => b.r - a.r);
        const picked: typeof cand = [];
        for (const c of cand) { if (picked.length >= 3) break; if (picked.every((p) => Math.hypot(p.x - c.x, p.y - c.y) > p.r + c.r * 0.5)) picked.push(c); }
        for (const p of picked) {
          g.beginPath(); g.arc(X(p.x), Y(p.y), p.r * s, 0, Math.PI * 2);
          g.strokeStyle = "rgba(198,244,50,0.9)"; g.setLineDash([3, 3]); g.lineWidth = 1.5; g.stroke(); g.setLineDash([]);
          g.fillStyle = "rgba(198,244,50,0.08)"; g.fill();
          g.fillStyle = "#c6f432"; g.font = `600 ${Math.max(10, s * 2.2)}px system-ui, -apple-system, Segoe UI, sans-serif`;
          g.fillText(`${(p.r * 2).toFixed(0)} m gap`, X(p.x) - 18, Y(p.y) + 4);
        }
      }
    }
    if (layers.network) {
      const pos = new Map<string, [number, number]>();
      for (const st of engine.stats.values()) if (st.n) pos.set(st.id, [st.sumX / st.n, st.sumY / st.n]);
      const mx = Math.max(1, ...engine.passLinks.values());
      for (const [k, v] of engine.passLinks) {
        if (v < 2) continue;
        const [a, b] = k.split(">");
        const pa = pos.get(a), pb = pos.get(b);
        if (!pa || !pb) continue;
        const team = engine.stats.get(a)?.team ?? "home";
        g.strokeStyle = hex(teamCol(team), 0.15 + (v / mx) * 0.7); g.lineWidth = 0.6 + (v / mx) * 5;
        g.beginPath(); g.moveTo(X(pa[0]), Y(pa[1])); g.lineTo(X(pb[0]), Y(pb[1])); g.stroke();
      }
      for (const [id, p] of pos) {
        const st = engine.stats.get(id)!;
        if (st.team !== "home" && st.team !== "away") continue;
        g.beginPath(); g.arc(X(p[0]), Y(p[1]), 3 + Math.sqrt(st.touches) * 0.6, 0, Math.PI * 2);
        g.fillStyle = hex(teamCol(st.team), 0.35); g.fill();
      }
    }
    if (layers.trails) {
      for (const a of ag) {
        const hst = engine.history(a.id, frame.i, 5, 2);
        if (hst.length < 2) continue;
        g.strokeStyle = hex(teamCol(a.team), 0.4); g.lineWidth = 1.2;
        g.beginPath(); hst.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke();
      }
    }
    const holder = ag.find((a) => a.id === frame.possession.playerId);
    if (layers.options && holder) {
      for (const o of options.slice(0, 10)) {
        const tgt = ag.find((a) => a.id === o.to);
        if (!tgt) continue;
        g.strokeStyle = o.offside ? "rgba(156,163,175,0.5)" : `hsla(${o.p * 120},90%,55%,${0.35 + o.p * 0.6})`;
        g.lineWidth = 1 + o.p * 3;
        g.setLineDash(o.offside ? [2, 4] : []);
        g.beginPath(); g.moveTo(X(holder.x), Y(holder.y)); g.lineTo(X(tgt.x), Y(tgt.y)); g.stroke(); g.setLineDash([]);
        g.fillStyle = "rgba(6,8,12,0.75)";
        const mx = (X(holder.x) + X(tgt.x)) / 2, my = (Y(holder.y) + Y(tgt.y)) / 2;
        g.fillRect(mx - 14, my - 8, 28, 15);
        g.fillStyle = "#e8eef5"; g.font = "600 10px system-ui, -apple-system, Segoe UI, sans-serif"; g.textAlign = "center";
        g.fillText(o.offside ? "OFF" : `${Math.round(o.p * 100)}%`, mx, my + 3);
        g.textAlign = "start";
      }
    }
    if (sim) {
      for (const smp of sim.samples) {
        const col = smp.outcome === "complete" ? "rgba(74,222,128,0.6)" : smp.outcome === "loose-won" ? "rgba(250,204,21,0.6)" : smp.outcome === "offside" ? "rgba(156,163,175,0.6)" : "rgba(251,113,133,0.7)";
        g.fillStyle = col;
        g.beginPath(); g.arc(X(smp.ix ?? smp.tx), Y(smp.iy ?? smp.ty), 1.8, 0, Math.PI * 2); g.fill();
      }
      for (const d of sim.defenders) {
        const o = ag.find((a) => a.id === d.id);
        if (!o) continue;
        g.strokeStyle = "rgba(232,238,245,0.5)"; g.setLineDash([2, 3]);
        g.beginPath(); g.moveTo(X(o.x), Y(o.y)); g.lineTo(X(d.x), Y(d.y)); g.stroke(); g.setLineDash([]);
        g.beginPath(); g.arc(X(d.x), Y(d.y), s * 0.9, 0, Math.PI * 2); g.strokeStyle = "rgba(232,238,245,0.7)"; g.stroke();
      }
    }
    if (layers.forecast) {
      for (const fc of forecasts) {
        const a = ag.find((q) => q.id === fc.id);
        const col = fc.isBall ? "#c6f432" : teamCol(a?.team ?? "unknown");
        fc.modes.slice(0, 4).forEach((m) => {
          g.strokeStyle = hex(col, 0.15 + m.p * 0.8); g.lineWidth = 1 + m.p * 2.5;
          g.beginPath(); m.path.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke();
        });
        const best = fc.modes[0].path;
        for (const k of forecasts.length > 4 ? [14] : [4, 14]) {
          const p = best[k];
          g.beginPath(); g.arc(X(p[0]), Y(p[1]), fc.r50[k] * s, 0, Math.PI * 2);
          g.strokeStyle = hex(col, 0.6); g.lineWidth = 1.2; g.stroke();
          g.beginPath(); g.arc(X(p[0]), Y(p[1]), fc.r90[k] * s, 0, Math.PI * 2);
          g.strokeStyle = hex(col, 0.25); g.setLineDash([2, 3]); g.stroke(); g.setLineDash([]);
        }
        const end = best[best.length - 1];
        g.beginPath(); g.arc(X(end[0]), Y(end[1]), 2.5, 0, Math.PI * 2); g.fillStyle = hex(col, 0.9); g.fill();
      }
    }
    for (const a of ag) {
      const sel = a.id === selected;
      const r = sel ? 1.25 : 0.95;
      const gk = info.goalkeepers && (info.goalkeepers.home === a.id || info.goalkeepers.away === a.id);
      g.beginPath(); g.arc(X(a.x), Y(a.y), r * s, 0, Math.PI * 2);
      g.fillStyle = gk ? (a.team === "home" ? "#facc15" : "#a3e635") : teamCol(a.team);
      g.globalAlpha = a.measured === false ? 0.45 : 1;
      g.fill();
      g.globalAlpha = 1;
      g.lineWidth = sel ? 2.5 : 1; g.strokeStyle = sel ? "#fff" : "rgba(0,0,0,0.6)"; g.stroke();
      if (Math.hypot(a.vx, a.vy) > 0.5) {
        g.strokeStyle = "rgba(255,255,255,0.65)"; g.lineWidth = 1;
        g.beginPath(); g.moveTo(X(a.x), Y(a.y)); g.lineTo(X(a.x + a.vx * 0.8), Y(a.y + a.vy * 0.8)); g.stroke();
      }
      const st = engine.stats.get(a.id);
      g.fillStyle = "#06080c"; g.font = `700 ${Math.max(8, s * 1.1)}px system-ui, -apple-system, Segoe UI, sans-serif`; g.textAlign = "center";
      g.fillText(st?.jersey != null ? String(st.jersey) : "", X(a.x), Y(a.y) + s * 0.4);
      g.textAlign = "start";
    }
    if (frame.ball) {
      g.beginPath(); g.arc(X(frame.ball.x), Y(frame.ball.y), 0.6 * s, 0, Math.PI * 2);
      g.fillStyle = frame.ball.measured ? "#ffffff" : "rgba(255,255,255,0.4)"; g.fill();
      g.strokeStyle = "#c6f432"; g.lineWidth = 1.5; g.stroke();
    }
  });

  const toPitch = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const { s } = geom.current;
    return [(e.clientX - r.left) / s - PAD - L / 2, (e.clientY - r.top) / s - PAD - W / 2] as const;
  };
  const hit = (x: number, y: number) => {
    const ag = agents ?? frame?.agents ?? [];
    let best: string | null = null, bd = 2.2;
    for (const a of ag) { const d = Math.hypot(a.x - x, a.y - y); if (d < bd) { bd = d; best = a.id; } }
    return best;
  };
  return (
    <canvas
      ref={ref}
      className={`block w-full touch-none rounded-xl ${draggable ? "cursor-grab" : "cursor-pointer"} ${className}`}
      onPointerDown={(e) => {
        const [x, y] = toPitch(e);
        const id = hit(x, y);
        onSelect?.(id);
        if (draggable && id) { drag.current = id; (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId); }
      }}
      onPointerMove={(e) => { if (drag.current && onDrag) { const [x, y] = toPitch(e); onDrag(drag.current, Math.max(-L / 2, Math.min(L / 2, x)), Math.max(-W / 2, Math.min(W / 2, y))); } }}
      onPointerUp={() => { drag.current = null; }}
    />
  );
}

function hex(c: string, a: number) {
  const n = c.replace("#", "");
  const v = n.length === 3 ? n.split("").map((x) => x + x).join("") : n;
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

function convexHull(pts: [number, number][]) {
  if (pts.length < 3) return pts;
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}
