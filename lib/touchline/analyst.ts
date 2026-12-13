/**
 * Grounded tactical analyst. A question is routed to structured tools that read the engine's
 * state (detected events, tracking stats, shapes, pitch control, pass options). Every claim in
 * an answer carries evidence (timestamp, player ids, measured values) and nothing is generated
 * that a tool did not return. Optionally a local LLM (Ollama) may rephrase the tool output; it
 * is given only that output and told not to add facts.
 */
import type { LiveEngine } from "./engine";
import type { GameFrame } from "./schema";
import { dominantRegions, passOptions, pitchControl, type PassModelJSON, type XT } from "./models";

export type Evidence = { label: string; t?: number; ids?: string[]; value?: string };
export type Answer = { text: string; evidence: Evidence[]; tool: string; confidence: "high" | "medium" | "low"; caveat?: string };
export type AnalystCtx = { engine: LiveEngine; now: number; pass?: PassModelJSON | null; xt?: XT | null; annotations?: { t: number; type: string; sub: string; team: string; from: string | null }[] };

export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const teamName = (e: LiveEngine, t: "home" | "away") => e.info.teams[t].name;
const lab = (e: LiveEngine, id: string | null | undefined) => {
  if (!id) return "unknown player";
  const st = e.stats.get(id);
  return st?.jersey != null ? `#${st.jersey} (${id})` : id;
};

export const SUGGESTIONS = [
  "Who has covered the most distance?",
  "Where is the defensive structure weakest right now?",
  "Which passing options were available before possession was last lost?",
  "How did the formation change after half time?",
  "Which players are consistently isolated?",
  "Which player created the most space?",
  "Who is pressing the most?",
  "What happened around minute 30?",
  "What adjustments could improve progression?",
];

export function ask(q: string, ctx: AnalystCtx): Answer {
  const s = q.toLowerCase();
  const e = ctx.engine;
  if (e.length === 0) return { text: "No match data has arrived yet. Start a source first.", evidence: [], tool: "none", confidence: "high" };
  const minute = s.match(/(\d{1,3})(?:st|nd|rd|th)?\s*(?:min|minute|')/) ?? s.match(/minute\s*(\d{1,3})/);
  if (minute) return aroundMinute(Number(minute[1]), ctx);
  if (/(isolat|alone|cut off)/.test(s)) return isolated(ctx);
  if (/(space|dominant|room)/.test(s) && /(creat|most|who|which)/.test(s)) return spaceCreation(ctx);
  if (/(weak|gap|hole|vulnerab|exploit)/.test(s)) return weakness(ctx);
  if (/(lost|turnover|before possession|giveaway|gave the ball)/.test(s)) return beforeLoss(ctx);
  if (/(formation|shape|system)/.test(s)) return formation(ctx);
  if (/(press|pressing|pressure)/.test(s)) return pressing(ctx);
  if (/(distance|ran|run the most|work ?rate|covered)/.test(s)) return distance(ctx);
  if (/(fast|sprint|speed|quick)/.test(s)) return speed(ctx);
  if (/(shot|chance|goal|conced|scor)/.test(s)) return shots(ctx);
  if (/(pass|combination|network|link)/.test(s)) return passing(ctx);
  if (/(possession|control|domina|ball)/.test(s)) return possession(ctx);
  if (/(improve|adjust|progress|should|recommend|advice)/.test(s)) return progression(ctx);
  if (/(counter|transition|break)/.test(s)) return counters(ctx);
  return {
    text: "I can only answer from what the tracking data shows. Try one of the suggested questions, or ask about distance, speed, pressing, formations, possession, passing, shots, space, weaknesses or a specific minute.",
    evidence: [], tool: "router", confidence: "high",
  };
}

function frameNow(ctx: AnalystCtx) { return ctx.engine.frameAt(ctx.engine.indexAt(ctx.now)); }
function eventsSoFar(ctx: AnalystCtx) { return ctx.engine.eventsUntil(ctx.now); }

function distance(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const rows = [...e.stats.values()].filter((p) => p.team === "home" || p.team === "away").sort((a, b) => b.distance - a.distance).slice(0, 5);
  const top = rows[0];
  return {
    tool: "player_stats(distance)", confidence: "high",
    text: `${lab(e, top.id)} (${teamName(e, top.team as "home")}) has covered the most ground: ${(top.distance / 1000).toFixed(2)} km, ${(top.hsr / 1000).toFixed(2)} km of it above 19.8 km/h. Next: ${rows.slice(1, 4).map((r) => `${lab(e, r.id)} ${(r.distance / 1000).toFixed(2)} km`).join(", ")}.`,
    evidence: rows.map((r) => ({ label: `${lab(e, r.id)}: ${(r.distance / 1000).toFixed(2)} km in ${(r.seconds / 60).toFixed(0)} min`, ids: [r.id] })),
    caveat: "Distances are integrated from tracking positions to the current moment; tracking jumps over 12.5 m/s are discarded.",
  };
}

function speed(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const rows = [...e.stats.values()].filter((p) => p.team === "home" || p.team === "away").sort((a, b) => b.topSpeed - a.topSpeed).slice(0, 5);
  const spr = [...e.stats.values()].sort((a, b) => b.sprints - a.sprints)[0];
  return {
    tool: "player_stats(speed)", confidence: "medium",
    text: `Top speed so far: ${lab(e, rows[0].id)} at ${(rows[0].topSpeed * 3.6).toFixed(1)} km/h. Most sprints (>25.2 km/h): ${lab(e, spr.id)} with ${spr.sprints} (${spr.sprint.toFixed(0)} m).`,
    evidence: rows.map((r) => ({ label: `${lab(e, r.id)}: ${(r.topSpeed * 3.6).toFixed(1)} km/h peak, ${r.sprints} sprints`, ids: [r.id] })),
    caveat: "Speeds come from smoothed positional differences; short peaks are sensitive to tracking noise.",
  };
}

function pressing(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const ev = eventsSoFar(ctx).filter((x) => x.kind === "press");
  const byTeam = { home: ev.filter((x) => x.team === "home").length, away: ev.filter((x) => x.team === "away").length };
  const top = [...e.stats.values()].sort((a, b) => b.pressures - a.pressures).slice(0, 3);
  if (!ev.length) return { tool: "events(press)", confidence: "medium", text: "No pressing sequences (two or more players within 5 m of the ball carrier for 1.5 s) have been detected yet.", evidence: [] };
  return {
    tool: "events(press)", confidence: "medium",
    text: `${teamName(e, "home")} have produced ${byTeam.home} pressing sequences and ${teamName(e, "away")} ${byTeam.away}. Most involved: ${top.map((p) => `${lab(e, p.id)} (${p.pressures})`).join(", ")}.`,
    evidence: ev.slice(-5).reverse().map((x) => ({ label: `${clock(x.t)} ${teamName(e, x.team)} press on ${lab(e, x.to)}: ${x.note}`, t: x.t, ids: [x.from ?? "", x.to ?? ""] })),
    caveat: "Press detection is a rule on tracking geometry, evaluated in the scorecard; it does not see intent.",
  };
}

function formation(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const fs = e.formations.filter((f) => f.t <= ctx.now);
  if (!fs.length) return { tool: "formations", confidence: "low", text: "Not enough play yet to estimate formations (they use 30 s of average positions).", evidence: [] };
  const mode = (arr: (string | null)[]) => { const c = new Map<string, number>(); arr.forEach((v) => v && c.set(v, (c.get(v) ?? 0) + 1)); return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "unclear"; };
  const half2 = fs.find((f) => {
    const i = e.indexAt(f.t);
    return e.frameAt(i).period === 2;
  });
  const first = fs.filter((f) => !half2 || f.t < half2.t), second = half2 ? fs.filter((f) => f.t >= half2.t) : [];
  const last = fs[fs.length - 1];
  const changes: { t: number; team: string; from: string; to: string }[] = [];
  for (const team of ["home", "away"] as const) {
    let cur = "";
    let run = 0;
    let cand = "";
    for (const f of fs) {
      const v = f[team];
      if (!v) continue;
      if (v === cand) run++; else { cand = v; run = 1; }
      if (run >= 6 && cand !== cur) { if (cur) changes.push({ t: f.t, team, from: cur, to: cand }); cur = cand; }
    }
  }
  const text = second.length
    ? `First half: ${teamName(e, "home")} mostly ${mode(first.map((f) => f.home))}, ${teamName(e, "away")} mostly ${mode(first.map((f) => f.away))}. After half time: ${teamName(e, "home")} ${mode(second.map((f) => f.home))}, ${teamName(e, "away")} ${mode(second.map((f) => f.away))}.`
    : `Current shapes: ${teamName(e, "home")} ${last.home ?? "unclear"}, ${teamName(e, "away")} ${last.away ?? "unclear"}. Most common so far: ${mode(fs.map((f) => f.home))} and ${mode(fs.map((f) => f.away))}.`;
  return {
    tool: "formations", confidence: "medium", text,
    evidence: changes.slice(-6).map((c) => ({ label: `${clock(c.t)} ${teamName(e, c.team as "home")} ${c.from} → ${c.to} (held 30 s+)`, t: c.t })),
    caveat: "Formations are clustered from 30 s of average outfield depths; they describe shape, not the coach's instructions.",
  };
}

function possession(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const tl = e.timeline.filter((p) => p.t <= ctx.now && p.poss);
  const home = tl.filter((p) => p.poss === "home").length / Math.max(1, tl.length);
  const last5 = tl.filter((p) => p.t > ctx.now - 300);
  const h5 = last5.filter((p) => p.poss === "home").length / Math.max(1, last5.length);
  return {
    tool: "timeline(possession)", confidence: "high",
    text: `Ball possession so far: ${teamName(e, "home")} ${(home * 100).toFixed(0)}%, ${teamName(e, "away")} ${((1 - home) * 100).toFixed(0)}%. Over the last 5 minutes: ${(h5 * 100).toFixed(0)}% / ${((1 - h5) * 100).toFixed(0)}%.`,
    evidence: [{ label: `${tl.length} one-second samples of the nearest-player possession estimate`, value: `${(home * 100).toFixed(1)}%` }],
    caveat: "Possession is the team of the last player within 1.6 m of the ball, so loose balls count for the last team in control.",
  };
}

function shots(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const ev = eventsSoFar(ctx).filter((x) => x.kind === "shot");
  const ann = (ctx.annotations ?? []).filter((a) => a.t <= ctx.now && a.type === "SHOT");
  const goals = ann.filter((a) => a.sub.includes("GOAL"));
  const parts = [`Detected from tracking: ${ev.filter((x) => x.team === "home").length} shots for ${teamName(e, "home")} and ${ev.filter((x) => x.team === "away").length} for ${teamName(e, "away")}.`];
  if (ann.length) parts.push(`Provider annotations so far (not GamePlan detections): ${ann.length} shots, ${goals.length} goals${goals.length ? ` at ${goals.map((g) => `${clock(g.t)} (${g.team})`).join(", ")}` : ""}.`);
  const evid: Evidence[] = ev.slice(-6).reverse().map((x) => ({ label: `${clock(x.t)} ${teamName(e, x.team)} shot by ${lab(e, x.from)}: ${x.note}`, t: x.t, ids: x.from ? [x.from] : [] }));
  goals.forEach((g) => evid.push({ label: `${clock(g.t)} goal (${g.team}), provider annotation`, t: g.t, ids: g.from ? [g.from] : [] }));
  {
    const g = goals[goals.length - 1];
    if (g) {
      const before = e.eventsUntil(g.t).filter((x) => x.t > g.t - 20);
      if (before.length) parts.push(`In the 20 s before the latest goal: ${before.map((x) => `${x.kind} (${teamName(e, x.team)})`).join(", ")}.`);
    }
  }
  return { tool: "events(shot)", confidence: "medium", text: parts.join(" "), evidence: evid, caveat: "Shot detection uses ball speed and direction only; it cannot see the ball's height." };
}

function passing(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const links = [...e.passLinks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const ev = eventsSoFar(ctx);
  const done = ev.filter((x) => x.kind === "pass"), failed = ev.filter((x) => x.kind === "pass-failed");
  const byTeam = (t: "home" | "away") => { const d = done.filter((x) => x.team === t).length, f = failed.filter((x) => x.team === t).length; return `${d}/${d + f} (${((d / Math.max(1, d + f)) * 100).toFixed(0)}%)`; };
  return {
    tool: "events(pass) + pass_network", confidence: "medium",
    text: `Detected completed passes: ${teamName(e, "home")} ${byTeam("home")}, ${teamName(e, "away")} ${byTeam("away")}. Strongest combinations: ${links.slice(0, 3).map(([k, v]) => `${k.split(">").map((id) => lab(e, id)).join(" → ")} ×${v}`).join("; ")}.`,
    evidence: links.map(([k, v]) => ({ label: `${k.replace(">", " → ")}: ${v} passes`, ids: k.split(">") })),
  };
}

function beforeLoss(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const loss = eventsSoFar(ctx).filter((x) => x.kind === "pass-failed" || (x.kind === "possession-change")).pop();
  if (!loss) return { tool: "events(turnover)", confidence: "high", text: "No turnovers have been detected yet.", evidence: [] };
  if (!ctx.pass || !ctx.xt) return { tool: "events(turnover)", confidence: "low", text: "The pass model is still loading.", evidence: [] };
  const lostBy: "home" | "away" = loss.kind === "pass-failed" ? loss.team : (loss.team === "home" ? "away" : "home");
  // last frame before the turnover where the losing team held the ball
  let i = e.indexAt(loss.t - 0.1);
  let f: GameFrame | null = null;
  for (let k = 0; k < 40 && i >= 0; k++, i--) { const g = e.frameAt(i); if (g.possession.team === lostBy && g.possession.playerId) { f = g; break; } }
  if (!f) return { tool: "events(turnover)", confidence: "low", text: `Possession was lost at ${clock(loss.t)}, but the carrier could not be identified just before it.`, evidence: [{ label: `${clock(loss.t)} turnover`, t: loss.t }] };
  const opts = passOptions(f, e.info, ctx.pass, ctx.xt, e.attackDir(lostBy, f.period));
  const best = opts.slice(0, 3);
  return {
    tool: "pass_options(frame before turnover)", confidence: "medium",
    text: `${teamName(e, lostBy)} lost the ball at ${clock(loss.t)} (${loss.kind === "pass-failed" ? "pass intercepted" : "duel / loose ball"}). At ${clock(f.t)}, ${lab(e, f.possession.playerId)} had ${opts.length} options; the model's best: ${best.map((o) => `${lab(e, o.to)} (completion ${(o.p * 100).toFixed(0)}%, xT gain ${o.xtGain >= 0 ? "+" : ""}${o.xtGain.toFixed(3)})`).join(", ")}.`,
    evidence: [{ label: `${clock(f.t)} carrier ${lab(e, f.possession.playerId)}`, t: f.t }, { label: `${clock(loss.t)} turnover`, t: loss.t }, ...best.map((o) => ({ label: `option ${lab(e, o.to)}: lane clearance ${o.laneMin.toFixed(1)} m, ${o.dist.toFixed(0)} m`, t: f!.t, ids: [o.to] }))],
    caveat: "Completion probabilities come from the trained pass model (held-out AUC in the scorecard). Value uses the open xT grid and is an estimate.",
  };
}

function weakness(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const f = frameNow(ctx);
  const pc = pitchControl(f, e.info, 24, 16);
  const def: "home" | "away" = f.possession.team === "home" ? "away" : "home";
  const att = def === "home" ? "away" : "home";
  const dir = e.attackDir(att, f.period);
  const L = e.info.pitch.length, W = e.info.pitch.width;
  // cells in the defending team's half (attacking third for the opponent) controlled by the attackers
  let best = { v: 0, x: 0, y: 0 };
  for (let j = 0; j < pc.ny; j++) for (let i = 0; i < pc.nx; i++) {
    const x = -L / 2 + (i + 0.5) * (L / pc.nx), y = -W / 2 + (j + 0.5) * (W / pc.ny);
    const ax = x * dir;
    if (ax < 10) continue;
    const pAtt = att === "home" ? pc.home[j * pc.nx + i] : 1 - pc.home[j * pc.nx + i];
    const v = pAtt * (0.5 + ax / L);
    if (v > best.v) best = { v, x, y };
  }
  const sh = e.shapes(f)[def];
  const zone = `${Math.abs(best.y) < 10 ? "central" : best.y * dir > 0 ? "right" : "left"} channel, ${Math.round(L / 2 - best.x * dir)} m from goal`;
  return {
    tool: "pitch_control(now) + team_shape", confidence: "medium",
    text: `At ${clock(f.t)} ${teamName(e, def)}'s most exposed area is the ${zone}, where ${teamName(e, att)} would control a ball played now with ${(best.v / (0.5 + (best.x * dir) / L) * 100).toFixed(0)}% probability. Their block is ${sh ? `${sh.width.toFixed(0)} m wide and ${sh.depth.toFixed(0)} m deep, with the last line ${sh.lineHeight?.toFixed(0)} m from goal` : "not fully visible"}.`,
    evidence: [{ label: `${clock(f.t)} pitch-control snapshot (${pc.ms.toFixed(0)} ms)`, t: f.t, value: `(${best.x.toFixed(0)}, ${best.y.toFixed(0)}) m` }],
    caveat: "Pitch control is a physics model (Spearman 2018) of who would reach the ball first, not a guarantee.",
  };
}

function sampledFrames(ctx: AnalystCtx, every = 10) {
  const e = ctx.engine;
  return e.timeline.filter((p, k) => p.t <= ctx.now && k % every === 0).map((p) => e.frameAt(p.i));
}

function isolated(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const acc = new Map<string, { s: number; n: number }>();
  for (const f of sampledFrames(ctx)) {
    for (const a of f.agents) {
      if (a.team !== "home" && a.team !== "away") continue;
      let m = 1e9;
      for (const b of f.agents) if (b !== a && b.team === a.team) m = Math.min(m, Math.hypot(a.x - b.x, a.y - b.y));
      const r = acc.get(a.id) ?? { s: 0, n: 0 };
      r.s += m; r.n++;
      acc.set(a.id, r);
    }
  }
  const gk = new Set(Object.values(e.info.goalkeepers ?? {}));
  const rows = [...acc.entries()].filter(([id, r]) => r.n >= 5 && !gk.has(id)).map(([id, r]) => ({ id, d: r.s / r.n })).sort((a, b) => b.d - a.d).slice(0, 4);
  if (!rows.length) return { tool: "spacing", confidence: "low", text: "Not enough play sampled yet.", evidence: [] };
  return {
    tool: "spacing(nearest teammate, sampled every 10 s)", confidence: "medium",
    text: `Most isolated outfield players (average distance to the nearest teammate): ${rows.map((r) => `${lab(e, r.id)} ${r.d.toFixed(1)} m`).join(", ")}.`,
    evidence: rows.map((r) => ({ label: `${lab(e, r.id)}: ${r.d.toFixed(1)} m average gap`, ids: [r.id] })),
    caveat: "Goalkeepers are excluded. Isolation can be a role (a target forward) rather than a problem.",
  };
}

function spaceCreation(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const acc = new Map<string, { s: number; n: number; team: string }>();
  for (const f of sampledFrames(ctx, 20)) {
    const dr = dominantRegions(f.agents, e.info, 30, 20);
    for (const [id, v] of dr) { const a = f.agents.find((q) => q.id === id)!; const r = acc.get(id) ?? { s: 0, n: 0, team: a.team }; r.s += v; r.n++; acc.set(id, r); }
  }
  const gk = new Set(Object.values(e.info.goalkeepers ?? {}));
  const rows = [...acc.entries()].filter(([id, r]) => r.n >= 3 && !gk.has(id)).map(([id, r]) => ({ id, a: r.s / r.n, team: r.team })).sort((a, b) => b.a - a.a).slice(0, 5);
  if (!rows.length) return { tool: "dominant_region", confidence: "low", text: "Not enough play sampled yet.", evidence: [] };
  return {
    tool: "dominant_region(time-to-intercept, sampled every 20 s)", confidence: "low",
    text: `Largest average dominant region (area each player would reach first): ${rows.map((r) => `${lab(e, r.id)} ${r.a.toFixed(0)} m²`).join(", ")}.`,
    evidence: rows.map((r) => ({ label: `${lab(e, r.id)}: ${r.a.toFixed(0)} m² average`, ids: [r.id] })),
    caveat: "This measures space a player commands, a proxy for space creation. It is not a validated measure of player quality.",
  };
}

function aroundMinute(m: number, ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const t = m * 60;
  if (t > ctx.now) return { tool: "events(window)", confidence: "high", text: `Minute ${m} has not been played yet in this feed (live clock ${clock(ctx.now)}).`, evidence: [] };
  const ev = e.eventsUntil(t + 60).filter((x) => x.t >= t - 60);
  const ann = (ctx.annotations ?? []).filter((a) => a.t >= t - 60 && a.t <= t + 60 && a.t <= ctx.now && ["SHOT", "CARD", "SET PIECE"].includes(a.type));
  const count = (k: string) => ev.filter((x) => x.kind === k).length;
  const tl = e.timeline.filter((p) => p.t >= t - 60 && p.t <= t + 60);
  const home = tl.filter((p) => p.poss === "home").length / Math.max(1, tl.length);
  return {
    tool: "events(window ±60 s) + timeline", confidence: "medium",
    text: `Between ${clock(t - 60)} and ${clock(t + 60)}: ${teamName(e, "home")} had ${(home * 100).toFixed(0)}% of the ball. Detected ${count("pass")} completed passes, ${count("pass-failed")} failed, ${count("possession-change")} turnovers, ${count("press")} pressing sequences, ${count("shot")} shots.${ann.length ? ` Provider annotations: ${ann.map((a) => `${a.type.toLowerCase()} ${a.sub.toLowerCase()} (${a.team}) at ${clock(a.t)}`).join("; ")}.` : ""}`,
    evidence: ev.filter((x) => x.kind !== "pass" && x.kind !== "possession-change").slice(0, 8).map((x) => ({ label: `${clock(x.t)} ${x.kind} ${teamName(e, x.team)}${x.from ? ` ${lab(e, x.from)}` : ""}`, t: x.t })),
  };
}

function counters(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const ev = eventsSoFar(ctx).filter((x) => x.kind === "counter");
  return {
    tool: "events(counter)", confidence: "medium",
    text: ev.length ? `${ev.length} counter-attacks detected (turnover in own half, ball 30 m+ upfield within 10 s): ${teamName(e, "home")} ${ev.filter((x) => x.team === "home").length}, ${teamName(e, "away")} ${ev.filter((x) => x.team === "away").length}.` : "No counter-attacks detected yet.",
    evidence: ev.slice(-6).reverse().map((x) => ({ label: `${clock(x.t)} ${teamName(e, x.team)}: ${x.note}`, t: x.t })),
  };
}

function progression(ctx: AnalystCtx): Answer {
  const e = ctx.engine;
  const ev = eventsSoFar(ctx);
  const out: string[] = [];
  const evid: Evidence[] = [];
  for (const team of ["home", "away"] as const) {
    const fails = ev.filter((x) => x.kind === "pass-failed" && x.team === team);
    const dir = (t: number) => e.attackDir(team, e.frameAt(e.indexAt(t)).period);
    const fwdFails = fails.filter((x) => x.ex !== undefined && ((x.ex - x.x) * dir(x.t)) > 10);
    const carries = ev.filter((x) => x.kind === "progressive-run" && x.team === team).length;
    const tl = e.timeline.filter((p) => p.t <= ctx.now);
    const opp = team === "home" ? "away" : "home";
    const oppLine = tl.map((p) => (opp === "home" ? p.homeLine : p.awayLine)).filter((v): v is number => v !== null);
    const avgLine = oppLine.reduce((s, v) => s + v, 0) / Math.max(1, oppLine.length);
    out.push(`${teamName(e, team)}: ${fwdFails.length} of ${fails.length} lost passes were forward balls of 10 m+, ${carries} progressive carries; the opponent's last line averages ${avgLine.toFixed(0)} m from its goal${avgLine > 35 ? ", so there is space in behind for runs" : ", so the opponent sits deep and space is between the lines rather than behind"}.`);
    fwdFails.slice(-2).forEach((x) => evid.push({ label: `${clock(x.t)} ${teamName(e, team)} forward pass lost`, t: x.t, ids: x.from ? [x.from] : [] }));
  }
  return { tool: "events + timeline(line height)", confidence: "low", text: out.join(" "), evidence: evid, caveat: "These are observations from tracking that a coach could act on, not a validated prescription." };
}

/** Optional: let a local Ollama model rephrase a grounded answer. Returns null if unavailable. */
export async function rephraseLocal(question: string, a: Answer, model = "llama3.2"): Promise<string | null> {
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch("http://localhost:11434/api/generate", {
      method: "POST", signal: ctl.signal,
      body: JSON.stringify({ model, stream: false, prompt: `You are a football analyst. Rewrite the FACTS below as a short answer to the QUESTION. Use only these facts and numbers; do not add any event, player or statistic.\nQUESTION: ${question}\nFACTS: ${a.text}\nEVIDENCE: ${a.evidence.map((x) => x.label).join("; ")}` }),
    });
    clearTimeout(to);
    if (!r.ok) return null;
    const j = await r.json();
    return typeof j.response === "string" ? j.response.trim() : null;
  } catch { return null; }
}
