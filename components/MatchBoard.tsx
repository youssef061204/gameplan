"use client";
import { useState } from "react";
import type { Player, Summary, TeamDetail } from "@/lib/types";
import { ATTR_LABEL, SLOT_XY, keyDuels, midfieldBattle, shortName, teamBullets, teamOvr, xiPlayers, type Bullet } from "@/lib/insights";
import { Pitch } from "./Pitch";
import { abbr } from "./PitchLayers";

const US = "var(--accent)";
const THEM = "var(--accent2)";

function tier(ovr: number) {
  if (ovr >= 82) return "from-[#f5f7a8] to-[#c6f432] text-bg";
  if (ovr >= 72) return "from-[#a5f3fc] to-[#22d3ee] text-bg";
  if (ovr >= 62) return "from-[#cbd5e1] to-[#94a3b8] text-bg";
  return "from-[#475569] to-[#334155] text-text";
}

function Chip({ p, slot, side, x, y, selected, onSelect }: { p: Player; slot: string; side: "us" | "them"; x: number; y: number; selected: boolean; onSelect: () => void }) {
  return (
    <button
      onClick={onSelect}
      className="group absolute -translate-x-1/2 -translate-y-1/2 focus:outline-none"
      style={{ left: `${((x + 2) / 124) * 100}%`, top: `${((y + 2) / 84) * 100}%` }}
      aria-label={`${p.name}, ${slot}, rated ${p.ovr}`}
    >
      <div className={`relative flex flex-col items-center transition ${selected ? "scale-125 z-20" : "group-hover:scale-110"}`}>
        <div
          className={`grid h-7 w-7 place-items-center rounded-full bg-gradient-to-b ${tier(p.ovr)} text-[11px] font-extrabold shadow-lg shadow-black/60 ring-2 sm:h-9 sm:w-9 sm:text-sm`}
          style={{ ["--tw-ring-color" as string]: side === "us" ? US : THEM }}
        >
          {p.ovr}
        </div>
        <div className="mt-0.5 max-w-[5.5rem] truncate rounded bg-bg/85 px-1 text-[9px] font-semibold leading-tight sm:text-[11px]">
          {shortName(p.name)}
        </div>
        <div className="hidden text-[9px] font-bold sm:block" style={{ color: side === "us" ? US : THEM }}>{abbr(slot)}</div>
      </div>
    </button>
  );
}

function PlayerCard({ p, slot, side, teamName }: { p: Player; slot: string; side: "us" | "them"; teamName: string }) {
  const c = side === "us" ? US : THEM;
  return (
    <div className="rounded-2xl border bg-panel2 p-4" style={{ borderColor: c }}>
      <div className="flex items-start gap-3">
        <div className={`grid h-14 w-14 flex-none place-items-center rounded-xl bg-gradient-to-b ${tier(p.ovr)} font-display text-2xl font-extrabold`}>{p.ovr}</div>
        <div className="min-w-0">
          <div className="font-display truncate text-lg font-bold">{p.name}</div>
          <div className="text-xs text-muted">{slot} · {teamName}</div>
          <div className="mt-1 text-xs text-muted">{p.starts} starts · {Math.round(p.min)}′ · {p.goals}G {p.assists}A · {p.xg.toFixed(1)} xG</div>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2">
        {Object.entries(p.attrs).map(([k, v]) => (
          <div key={k}>
            <div className="flex justify-between text-[11px]"><span className="text-muted">{ATTR_LABEL[k] ?? k}</span><b className="tabular-nums">{v}</b></div>
            <div className="mt-0.5 h-1.5 rounded-full bg-bg"><div className="h-1.5 rounded-full" style={{ width: `${((v - 40) / 55) * 100}%`, background: c }} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function BulletList({ items, tone }: { items: Bullet[]; tone: "good" | "bad" | "aim" }) {
  const icon = tone === "good" ? "✓" : tone === "bad" ? "!" : "→";
  const cls = tone === "good" ? "bg-accent/15 text-accent" : tone === "bad" ? "bg-bad/15 text-bad" : "bg-accent2/15 text-accent2";
  return (
    <ul className="space-y-2">
      {items.map((b, i) => (
        <li key={i} className="flex gap-2.5 text-sm">
          <span className={`mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-full text-[11px] font-bold ${cls}`}>{icon}</span>
          <span><span className="font-medium">{b.text}</span>{b.detail && <span className="block text-xs text-muted">{b.detail}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

function ScoutPanel({ s, t, side }: { s: Summary; t: TeamDetail; side: "us" | "them" }) {
  const b = teamBullets(s, t);
  const c = side === "us" ? US : THEM;
  return (
    <div className="rounded-2xl border border-line bg-panel p-5">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-display text-lg font-bold" style={{ color: c }}>{t.name}</h3>
        <span className="flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-[11px] text-muted">
          <span className="h-2 w-2 rounded-full" style={{ background: s.styles[t.primary_style].color }} />{s.styles[t.primary_style].name}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-5">
        <div><div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">Strengths</div><BulletList items={b.strengths} tone="good" /></div>
        <div><div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">Weaknesses</div><BulletList items={b.weaknesses} tone="bad" /></div>
        <div><div className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-muted">How to beat them</div><BulletList items={b.exploit} tone="aim" /></div>
      </div>
    </div>
  );
}

export function MatchBoard({ s, us, them }: { s: Summary; us: TeamDetail; them: TeamDetail }) {
  const ux = xiPlayers(us), tx = xiPlayers(them);
  const [sel, setSel] = useState<{ side: "us" | "them"; id: number } | null>(null);
  const selected = sel ? (sel.side === "us" ? ux : tx).find((x) => x.p.id === sel.id) : null;
  const duels = keyDuels(us, them);
  const mid = midfieldBattle(us, them);
  const ovrU = teamOvr(us), ovrT = teamOvr(them);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-3">
        <div>
          <div className="font-display truncate text-lg font-bold sm:text-2xl" style={{ color: US }}>{us.name}</div>
          <div className="text-xs text-muted">{us.xi?.formation.split("").join("-")} · team rating <b className="text-text">{ovrU}</b></div>
        </div>
        <div className="font-display text-sm font-bold text-muted">VS</div>
        <div className="text-right">
          <div className="font-display truncate text-lg font-bold sm:text-2xl" style={{ color: THEM }}>{them.name}</div>
          <div className="text-xs text-muted">{them.xi?.formation.split("").join("-")} · team rating <b className="text-text">{ovrT}</b></div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_20rem]">
        {/* Pitch */}
        <div>
          <div className="relative overflow-hidden rounded-2xl border border-line">
            <Pitch />
            <div className="pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-[rgba(198,244,50,0.06)] to-transparent" />
            <div className="pointer-events-none absolute inset-y-0 right-0 w-1/2 bg-gradient-to-l from-[rgba(34,211,238,0.06)] to-transparent" />
            {ux.map(({ slot, p }) => {
              const [x, y] = SLOT_XY[slot] ?? [30, 40];
              return <Chip key={`u${p.id}`} p={p} slot={slot} side="us" x={x} y={y} selected={sel?.id === p.id} onSelect={() => setSel({ side: "us", id: p.id })} />;
            })}
            {tx.map(({ slot, p }) => {
              const [x, y] = SLOT_XY[slot] ?? [30, 40];
              return <Chip key={`t${p.id}`} p={p} slot={slot} side="them" x={120 - x} y={80 - y} selected={sel?.id === p.id} onSelect={() => setSel({ side: "them", id: p.id })} />;
            })}
          </div>
          <p className="mt-2 text-xs text-muted">Most-used starting XI in each team&apos;s favourite formation. Ratings are GamePlan ratings: per-90 percentiles within each role. Tap a player to see their card.</p>
        </div>

        {/* Side: selected player + midfield */}
        <div className="space-y-4">
          {selected ? (
            <PlayerCard p={selected.p} slot={selected.slot} side={sel!.side} teamName={sel!.side === "us" ? us.name : them.name} />
          ) : (
            <div className="grid grid-cols-1 h-40 place-items-center rounded-2xl border border-dashed border-line text-sm text-muted">Tap a player on the pitch</div>
          )}
          <div className="rounded-2xl border border-line bg-panel p-4">
            <div className="text-[11px] font-semibold uppercase tracking-widest text-muted">Midfield battle</div>
            <div className="mt-3 flex items-center justify-between text-sm font-bold">
              <span style={{ color: US }}>{mid.us}</span><span className="text-xs font-normal text-muted">{mid.usN} vs {mid.themN} midfielders</span><span style={{ color: THEM }}>{mid.them}</span>
            </div>
            <div className="mt-2 flex h-2.5 overflow-hidden rounded-full">
              <div style={{ width: `${(mid.us / (mid.us + mid.them || 1)) * 100}%`, background: US }} />
              <div style={{ flex: 1, background: THEM }} />
            </div>
            <p className="mt-2 text-xs text-muted">
              {Math.abs(mid.us - mid.them) <= 2 ? "Even contest in the middle. Set pieces and transitions will decide it." : `${mid.us > mid.them ? us.name : them.name} should control the centre of the pitch.`}
            </p>
          </div>
        </div>
      </div>

      {/* Key duels */}
      <div className="rounded-2xl border border-line bg-panel p-5">
        <h3 className="font-display text-lg font-bold">Key duels</h3>
        <p className="mb-4 text-sm text-muted">Who wins each 1v1 across the pitch: attacker threat (shooting, dribbling, creativity) against defender quality (defending, pressing).</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {duels.map((d, i) => {
            const attWins = d.att.score - d.def.score;
            const winner = attWins > 3 ? d.att : attWins < -3 ? d.def : null;
            const col = (side: "us" | "them") => (side === "us" ? US : THEM);
            return (
              <div key={i} className="rounded-xl border border-line bg-panel2 p-3">
                <div className="text-[11px] uppercase tracking-widest text-muted">{d.zone}</div>
                <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold" style={{ color: col(d.att.team) }}>{shortName(d.att.p.name)}</div>
                    <div className="text-[11px] text-muted">{abbr(d.att.slot)} · threat {d.att.score}</div>
                  </div>
                  <div className="text-xs text-muted">vs</div>
                  <div className="min-w-0 text-right">
                    <div className="truncate text-sm font-semibold" style={{ color: col(d.def.team) }}>{shortName(d.def.p.name)}</div>
                    <div className="text-[11px] text-muted">{abbr(d.def.slot)} · defence {d.def.score}</div>
                  </div>
                </div>
                <div className="mt-2 flex h-1.5 overflow-hidden rounded-full">
                  <div style={{ width: `${(d.att.score / (d.att.score + d.def.score)) * 100}%`, background: col(d.att.team) }} />
                  <div style={{ flex: 1, background: col(d.def.team) }} />
                </div>
                <div className="mt-2 text-xs">
                  {winner ? <span>Edge: <b style={{ color: col(winner.team) }}>{shortName(winner.p.name)}</b>{winner === d.att ? " should get joy here" : " should keep him quiet"}</span> : <span className="text-muted">Evenly matched</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Scouting bullets */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ScoutPanel s={s} t={us} side="us" />
        <ScoutPanel s={s} t={them} side="them" />
      </div>
    </div>
  );
}

/** Single-team lineup on a full pitch, plus the strengths / weaknesses / exploit summary. */
export function SquadBoard({ s, team }: { s: Summary; team: TeamDetail }) {
  const xi = xiPlayers(team);
  const [sel, setSel] = useState<number | null>(xi.sort((a, b) => b.p.ovr - a.p.ovr)[0]?.p.id ?? null);
  const selected = xi.find((x) => x.p.id === sel);
  if (!xi.length) return null;
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_22rem]">
      <div>
        <div className="relative overflow-hidden rounded-2xl border border-line">
          <Pitch />
          {xi.map(({ slot, p }) => {
            const [x, y] = SLOT_XY[slot] ?? [30, 40];
            return <Chip key={p.id} p={p} slot={slot} side="us" x={x * 1.9 + 2} y={y} selected={sel === p.id} onSelect={() => setSel(p.id)} />;
          })}
        </div>
        <p className="mt-2 text-xs text-muted">Typical XI in a {team.xi?.formation.split("").join("-")} ({team.xi?.matches} matches). Tap a player to see their card.</p>
        {selected && <div className="mt-4"><PlayerCard p={selected.p} slot={selected.slot} side="us" teamName={team.name} /></div>}
      </div>
      <ScoutPanel s={s} t={team} side="us" />
    </div>
  );
}
