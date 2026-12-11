import type { Summary, TeamDetail, TeamSummary } from "./types";

/** Mirror of pipeline/model.py gp_features(): [eloDiff/100, home, onehot(a), onehot(b), onehot(a,b)] */
export function predict(model: Summary["model"], eloDiff: number, home: number, a: number, b: number): number[] {
  const k = model.n_styles;
  const x = new Array(2 + 2 * k + k * k).fill(0);
  x[0] = eloDiff / 100;
  x[1] = home;
  x[2 + a] = 1;
  x[2 + k + b] = 1;
  x[2 + 2 * k + a * k + b] = 1;
  const logits = model.coef.map((row, c) => row.reduce((s, w, i) => s + w * x[i], model.intercept[c]));
  const m = Math.max(...logits);
  const e = logits.map((l) => Math.exp(l - m));
  const z = e.reduce((s, v) => s + v, 0);
  return e.map((v) => v / z); // [loss, draw, win]
}

export const expPts = (p: number[]) => p[2] * 3 + p[1];

export function styleProbs(t: TeamSummary): number[] {
  const tot = t.style_dist.reduce((s, v) => s + v, 0) || 1;
  return t.style_dist.map((v) => v / tot);
}

export type PlanRow = {
  style: number;
  probs: number[]; // averaged over opponent's style mix
  ep: number;
  usage: number; // how often our team actually plays it
  byOpp: number[][]; // [oppStyle] -> probs
};

export function buildPlan(summary: Summary, us: TeamSummary, them: TeamSummary, home: number): PlanRow[] {
  const k = summary.model.n_styles;
  const opp = styleProbs(them);
  const mine = styleProbs(us);
  const diff = us.elo - them.elo;
  const rows: PlanRow[] = [];
  for (let a = 0; a < k; a++) {
    const byOpp: number[][] = [];
    const agg = [0, 0, 0];
    for (let b = 0; b < k; b++) {
      const p = predict(summary.model, diff, home, a, b);
      byOpp.push(p);
      for (let c = 0; c < 3; c++) agg[c] += p[c] * opp[b];
    }
    rows.push({ style: a, probs: agg, ep: expPts(agg), usage: mine[a], byOpp });
  }
  return rows;
}

/** Rule-based scouting brief combining fingerprint extremes, playbook and weaknesses. */
export function scoutingBrief(
  summary: Summary,
  them: TeamDetail,
): { attack: string[]; defend: string[] } {
  const axes = summary.radar_axes;
  const r = them.radar;
  const get = (name: string) => r[axes.indexOf(name)];
  const attack: string[] = [];
  const defend: string[] = [];

  if (get("High line") >= 70) attack.push("They hold a high defensive line. Run in behind with early through balls and diagonal runs.");
  if (get("High line") <= 30) attack.push("They sit in a deep block. Be patient, use the half-spaces and cut-backs, and win second balls on the edge of the box.");
  if (get("Pressing") >= 70) attack.push("They press aggressively. Go long to bypass the first line or draw the press with the goalkeeper, then play through the gaps.");
  if (get("Pressing") <= 30) attack.push("Their press is passive. Build calmly through the thirds and let your centre-backs carry the ball forward.");
  if (get("Possession") >= 70) attack.push("They expect the ball. Concede possession in a compact mid-block and hit the transitions.");

  if (get("Counter threat") >= 70) defend.push("Lethal on the counter. Keep a rest-defence of 3 plus 2 behind the ball and use tactical fouls high up.");
  if (get("Crossing") >= 70) defend.push("Heavy crossers. Show them inside, keep the far post covered and win the aerial duels.");
  if (get("Dribbling") >= 70) defend.push("Lots of 1v1 dribbling. Double up on the flanks and avoid diving in.");
  if (get("Long balls") >= 70) defend.push("Direct long balls. Win first contact, set up a second-ball screen and push the line up after clearances.");
  if (get("Width") >= 70) defend.push("They stretch the pitch wide. Let the full-backs defend narrow and slide across as a unit.");

  const sig = [...them.playbook].filter((p) => p.count >= 8).sort((a, b) => b.lift - a.lift)[0];
  if (sig) {
    const pat = summary.patterns[sig.pattern];
    defend.push(`Signature move: “${pat.name}” (${(sig.lift * 100 - 100).toFixed(0)}% more often than the league average). Clog that lane.`);
  }
  const weak = [...them.weakness].sort((a, b) => b.vs_league - a.vs_league)[0];
  if (weak && weak.vs_league > 0) {
    const pat = summary.patterns[weak.pattern];
    attack.push(`Achilles heel: they concede ${weak.xg_pm.toFixed(2)} xG per match from “${pat.name}” (+${weak.vs_league.toFixed(2)} vs league). Target it.`);
  }
  if (!attack.length) attack.push("A balanced opponent with no structural weakness. Win the matchup battles and the set pieces.");
  if (!defend.length) defend.push("No single standout threat. Stay compact and control the transitions.");
  return { attack, defend };
}
