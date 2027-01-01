/**
 * A match report from the GPS files players' watches record.
 *
 * Watches note a position about once a second, a few metres off. Adding up those positions counts
 * the wobble as running, so each track is smoothed first. Distances are metres, times are seconds.
 */
export type Fix = { t: number; lat: number; lon: number };
export type XY = { t: number; x: number; y: number; v: number };
export type Window = { start: number; end: number };
export type PlayerReport = {
  name: string;
  minutes: number;
  distance: number;
  perMinute: number;
  highSpeed: number;
  sprints: number;
  topSpeed: number;
  /** Change in metres per minute from the first half to the second, as a share. */
  fade: number | null;
  /** Share of time in each of 12 x 8 zones, attacking left to right. */
  heat: number[];
  mean: { x: number; y: number };
};

export const PITCH = { length: 105, width: 68 };
export const ZONES = { x: 12, y: 8 };
export const HIGH_SPEED = 19.8 / 3.6;
export const SPRINT = 25.2 / 3.6;
const LONGEST_GAP = 10; // seconds without a fix that still count as one run of data

/**
 * How hard players accelerate (m/s²), and how much of the file's own jitter to expect in positions
 * (times the jitter) and in the speed of someone standing still (m/s, plus times the jitter).
 * Chosen on two tracked matches by scripts/eval-watch.ts.
 */
export const TUNING = { acceleration: 2.5, scatter: 1, still: 0.15, wobble: 0.4 };

const clean = (fixes: Fix[]) => {
  const good = fixes
    .filter((f) => Number.isFinite(f.t) && Math.abs(f.lat) <= 90 && Math.abs(f.lon) <= 180 && (f.lat || f.lon))
    .sort((a, b) => a.t - b.t);
  return good.filter((f, i) => !i || f.t > good[i - 1].t);
};

/** Reads a GPX, TCX or CSV (time, latitude, longitude) file. */
export function readTrack(text: string): Fix[] {
  const fixes: Fix[] = [];
  if (/<trkpt\b/.test(text)) {
    for (const [, attributes, body] of text.matchAll(/<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g)) {
      const lat = /\blat\s*=\s*["']([^"']+)/.exec(attributes);
      const lon = /\blon\s*=\s*["']([^"']+)/.exec(attributes);
      const time = /<time>([^<]+)/.exec(body);
      if (lat && lon && time) fixes.push({ t: Date.parse(time[1].trim()) / 1000, lat: +lat[1], lon: +lon[1] });
    }
    if (!fixes.length) throw new Error("has no times. Export the recorded activity, not a planned route.");
  } else if (/<Trackpoint\b/.test(text)) {
    for (const [, body] of text.matchAll(/<Trackpoint\b[^>]*>([\s\S]*?)<\/Trackpoint>/g)) {
      const get = (tag: string) => new RegExp(`<${tag}>([^<]+)`).exec(body)?.[1].trim();
      const [time, lat, lon] = [get("Time"), get("LatitudeDegrees"), get("LongitudeDegrees")];
      if (time && lat && lon) fixes.push({ t: Date.parse(time) / 1000, lat: +lat, lon: +lon });
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const [time, lat, lon] = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
      if (!time || !lat || !lon || !Number.isFinite(+lat)) continue;
      const t = /^\d+(\.\d+)?$/.test(time) ? +time / (+time > 1e11 ? 1000 : 1) : Date.parse(time) / 1000;
      fixes.push({ t, lat: +lat, lon: +lon });
    }
  }
  const good = clean(fixes);
  if (good.length < 60) throw new Error("has less than a minute of positions. Use a GPX, TCX or CSV export.");
  return good;
}

/** Metres east and north of a shared origin. */
export function project(fixes: Fix[], origin: { lat: number; lon: number }) {
  const east = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return fixes.map((f) => ({ t: f.t, x: (f.lon - origin.lon) * east, y: (f.lat - origin.lat) * 110574 }));
}

/** One axis of a Kalman smoother for a body that moves steadily and is pushed at random. */
function smoothAxis(t: number[], z: number[], acceleration: number, scatter: number) {
  const n = t.length;
  const r = scatter ** 2;
  const s = new Float64Array(n * 2);
  const P = new Float64Array(n * 3);
  const sp = new Float64Array(n * 2);
  const Pp = new Float64Array(n * 3);
  let [x, v, a, b, c] = [z[0], 0, r, 0, 25];
  for (let i = 0; i < n; i++) {
    if (i) {
      const d = t[i] - t[i - 1];
      const q = acceleration ** 2;
      x += v * d;
      a += 2 * d * b + d * d * c + (q * d ** 3) / 3;
      b += d * c + (q * d * d) / 2;
      c += q * d;
    }
    sp.set([x, v], i * 2);
    Pp.set([a, b, c], i * 3);
    const k = a / (a + r);
    const k2 = b / (a + r);
    const miss = z[i] - x;
    x += k * miss;
    v += k2 * miss;
    c -= k2 * b;
    b -= k * b;
    a -= k * a;
    s.set([x, v], i * 2);
    P.set([a, b, c], i * 3);
  }
  for (let i = n - 2; i >= 0; i--) {
    const d = t[i + 1] - t[i];
    const [a0, b0, c0] = P.subarray(i * 3, i * 3 + 3);
    const [a1, b1, c1] = Pp.subarray(i * 3 + 3, i * 3 + 6);
    const det = a1 * c1 - b1 * b1;
    const m0 = a0 + d * b0;
    const m1 = b0 + d * c0;
    const g00 = (m0 * c1 - b0 * b1) / det;
    const g01 = (b0 * a1 - m0 * b1) / det;
    const g10 = (m1 * c1 - c0 * b1) / det;
    const g11 = (c0 * a1 - m1 * b1) / det;
    const e0 = s[i * 2 + 2] - sp[i * 2 + 2];
    const e1 = s[i * 2 + 3] - sp[i * 2 + 3];
    s[i * 2] += g00 * e0 + g01 * e1;
    s[i * 2 + 1] += g10 * e0 + g11 * e1;
  }
  return s;
}

/** How far fixes jump about, in metres, measured where the player is hardly moving. */
export function jitter(points: { t: number; x: number; y: number }[]) {
  const size = 10;
  const calm: { moved: number; bends: number[] }[] = [];
  for (let i = 0; i + size < points.length; i += size) {
    const part = points.slice(i, i + size + 1);
    if (part[size].t - part[0].t > size * 2) continue;
    const bends: number[] = [];
    for (let k = 1; k < size; k++)
      for (const axis of ["x", "y"] as const)
        bends.push(Math.abs(part[k + 1][axis] - 2 * part[k][axis] + part[k - 1][axis]));
    calm.push({ moved: Math.hypot(part[size].x - part[0].x, part[size].y - part[0].y), bends });
  }
  if (!calm.length) return 0.5;
  calm.sort((a, b) => a.moved - b.moved);
  const bends = calm.slice(0, Math.ceil(calm.length * 0.3)).flatMap((c) => c.bends).sort((a, b) => a - b);
  // Independent jitter of 1 m gives a typical bend of 0.6745 x √6 m.
  return Math.max(0.1, bends[bends.length >> 1] / (0.6745 * Math.sqrt(6)));
}

/** Positions and speeds with the watch's wobble taken out. Long gaps split the track. */
export function smooth(points: { t: number; x: number; y: number }[], tuning = TUNING): XY[][] {
  const parts: XY[][] = [];
  const size = jitter(points);
  const wobble = tuning.still + tuning.wobble * size;
  let from = 0;
  for (let i = 1; i <= points.length; i++) {
    if (i < points.length && points[i].t - points[i - 1].t <= LONGEST_GAP) continue;
    const part = points.slice(from, i);
    from = i;
    if (part.length < 5) continue;
    const t = part.map((p) => p.t);
    const x = smoothAxis(t, part.map((p) => p.x), tuning.acceleration, tuning.scatter * size);
    const y = smoothAxis(t, part.map((p) => p.y), tuning.acceleration, tuning.scatter * size);
    parts.push(t.map((at, k) => ({ t: at, x: x[k * 2], y: y[k * 2], v: Math.sqrt(Math.max(0, x[k * 2 + 1] ** 2 + y[k * 2 + 1] ** 2 - wobble ** 2)) })));
  }
  return parts;
}

export type Running = { seconds: number; distance: number; highSpeed: number; sprints: number; topSpeed: number };

/** Running totals inside the given times. */
export function running(parts: XY[][], windows: Window[]): Running {
  const out = { seconds: 0, distance: 0, highSpeed: 0, sprints: 0, topSpeed: 0 };
  for (const part of parts) {
    let fast = 0; // seconds of the current sprint so far
    for (let i = 1; i < part.length; i++) {
      const [p, q] = [part[i - 1], part[i]];
      if (!windows.some((w) => p.t >= w.start && q.t <= w.end)) {
        fast = 0;
        continue;
      }
      const d = q.t - p.t;
      const v = (p.v + q.v) / 2;
      out.seconds += d;
      out.distance += v * d;
      if (v > HIGH_SPEED) out.highSpeed += v * d;
      // A sprint lasts at least a second. It ends when the player drops below high speed.
      // Speed is taken to change evenly between fixes, so one fast fix isn't a whole second.
      const before = fast;
      const [low, high] = [Math.min(p.v, q.v), Math.max(p.v, q.v)];
      if (high > SPRINT) fast += low >= SPRINT ? d : (d * (high - SPRINT)) / (high - low);
      if (before < 0.95 && fast >= 0.95) out.sprints++;
      if (q.v < HIGH_SPEED) fast = 0;
      if (q.v < 12) out.topSpeed = Math.max(out.topSpeed, q.v);
    }
  }
  return out;
}

export type Placement = { cx: number; cy: number; angle: number; sx: number; sy: number };

/** Finds the pitch: the smallest rectangle around where the team ran, long side as the length. */
export function findPitch(points: { x: number; y: number }[]): Placement {
  const step = Math.max(1, Math.floor(points.length / 6000));
  const some = points.filter((_, i) => i % step === 0);
  const edges = (values: number[]) => {
    const s = values.sort((a, b) => a - b);
    return [s[Math.floor(s.length * 0.003)], s[Math.ceil(s.length * 0.997) - 1]];
  };
  let best: (Placement & { size: number }) | null = null;
  for (let degrees = 0; degrees < 90; degrees += 1) {
    const angle = (degrees * Math.PI) / 180;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const [u0, u1] = edges(some.map((p) => p.x * c + p.y * s));
    const [v0, v1] = edges(some.map((p) => p.y * c - p.x * s));
    const [w, h] = [u1 - u0, v1 - v0];
    if (best && w * h >= best.size) continue;
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    const turned = h > w;
    best = {
      size: w * h,
      cx: u * c - v * s,
      cy: u * s + v * c,
      angle: turned ? angle + Math.PI / 2 : angle,
      sx: PITCH.length / Math.max(w, h),
      sy: PITCH.width / Math.min(w, h),
    };
  }
  if (!best) throw new Error("There are no positions inside the match times.");
  return best;
}

/** Pitch coordinates from the centre spot, attacking towards +x. */
export function place(p: { x: number; y: number }, at: Placement, flip: boolean) {
  const [c, s] = [Math.cos(at.angle), Math.sin(at.angle)];
  const [dx, dy] = [p.x - at.cx, p.y - at.cy];
  const sign = flip ? -1 : 1;
  const limit = (v: number, half: number) => Math.max(-half, Math.min(half, v));
  return {
    x: limit((dx * c + dy * s) * at.sx * sign, PITCH.length / 2),
    y: limit((dy * c - dx * s) * at.sy * sign, PITCH.width / 2),
  };
}

export type PlayerTrack = {
  name: string;
  parts: XY[][];
  /** How far fixes jump about, in metres. */
  jitter: number;
  /** Usual seconds between fixes. */
  spacing: number;
};
/** Match minutes a player came on and went off, when they weren't on for the whole match. */
export type Shift = { on?: number; off?: number };

const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** Smooths every player's file in one shared frame. */
export function prepare(players: { name: string; fixes: Fix[] }[]): PlayerTrack[] {
  const origin = players[0].fixes[0];
  return players.map(({ name, fixes }) => {
    const points = project(fixes, origin);
    return { name, parts: smooth(points), jitter: jitter(points), spacing: middle(points.slice(1).map((p, i) => p.t - points[i].t)) };
  });
}

/** The parts of the match a player was on for. */
export function onPitch(halves: Window[], { on = 0, off = Infinity }: Shift = {}): Window[] {
  let before = 0;
  return halves.map((w) => {
    const from = w.start - before;
    before += w.end - w.start;
    return { start: Math.max(w.start, from + on * 60), end: Math.min(w.end, from + off * 60) };
  });
}

/** The whole team's report. `halves` has one or two windows, and teams change ends between them. */
export function teamReport(
  tracks: PlayerTrack[],
  halves: Window[],
  flip = false,
  shifts: (Shift | undefined)[] = [],
): { players: PlayerReport[]; pitch: { length: number; width: number } } {
  const windows = tracks.map((_, i) => onPitch(halves, shifts[i]));
  const inside = (t: number, i: number) => windows[i].findIndex((w) => t >= w.start && t <= w.end);
  const pitch = findPitch(tracks.flatMap((track, i) => track.parts.flat().filter((p) => inside(p.t, i) >= 0)));
  return {
    pitch: { length: PITCH.length / pitch.sx, width: PITCH.width / pitch.sy },
    players: tracks.map(({ name, parts }, i) => {
      const r = running(parts, windows[i]);
      const each = windows[i].map((w) => running(parts, [w]));
      const rate = (x: Running) => (x.distance / x.seconds) * 60;
      const heat = new Array<number>(ZONES.x * ZONES.y).fill(0);
      const mean = { x: 0, y: 0 };
      let n = 0;
      for (const p of parts.flat()) {
        const half = inside(p.t, i);
        if (half < 0) continue;
        const at = place(p, pitch, flip !== (half === 1));
        const zx = Math.min(ZONES.x - 1, Math.floor((at.x / PITCH.length + 0.5) * ZONES.x));
        const zy = Math.min(ZONES.y - 1, Math.floor((at.y / PITCH.width + 0.5) * ZONES.y));
        heat[zy * ZONES.x + zx]++;
        mean.x += at.x;
        mean.y += at.y;
        n++;
      }
      return {
        name,
        minutes: r.seconds / 60,
        distance: r.distance,
        perMinute: r.seconds ? rate(r) : 0,
        highSpeed: r.highSpeed,
        sprints: r.sprints,
        topSpeed: r.topSpeed,
        fade: each.length === 2 && each.every((h) => h.seconds > 600) ? rate(each[1]) / rate(each[0]) - 1 : null,
        heat: heat.map((h) => h / Math.max(1, n)),
        mean: { x: mean.x / Math.max(1, n), y: mean.y / Math.max(1, n) },
      };
    }),
  };
}

/** Metres a minute for an average player, in blocks of time. Empty blocks are 0. */
export function teamPace(tracks: PlayerTrack[], window: Window, block: number): number[] {
  const count = Math.max(1, Math.round((window.end - window.start) / block));
  return Array.from({ length: count }, (_, i) => {
    const start = window.start + i * block;
    const end = i === count - 1 ? window.end : start + block;
    let [metres, seconds] = [0, 0];
    for (const t of tracks) {
      const r = running(t.parts, [{ start, end }]);
      metres += r.distance;
      seconds += r.seconds;
    }
    return seconds ? (metres / seconds) * 60 : 0;
  });
}

/** A first guess at kick-off, half-time and full time, from when the team moves and when it rests. */
export function guessHalves(tracks: PlayerTrack[]): Window[] {
  const some = tracks.filter((t) => t.parts.length);
  const start = middle(some.map((t) => t.parts[0][0].t));
  const end = middle(some.map((t) => t.parts[t.parts.length - 1].slice(-1)[0].t));
  const pace = teamPace(some, { start, end }, 60);
  const usual = middle(pace.filter((v) => v > 0));
  const busy = (i: number) => pace[i] > usual * 0.6;
  let first = 0;
  while (first < pace.length - 1 && !(busy(first) && busy(first + 1))) first++;
  let last = pace.length - 1;
  while (last > first + 1 && !(busy(last) && busy(last - 1))) last--;
  // Half-time is the longest rest in the middle half of the match, at least 4 minutes long.
  let rest = { from: 0, to: 0 };
  for (let i = first; i <= last; i++) {
    if (busy(i)) continue;
    let to = i;
    while (to < last && !busy(to)) to++;
    const centre = ((i + to) / 2 - first) / (last - first);
    if (centre > 0.25 && centre < 0.75 && to - i > rest.to - rest.from) rest = { from: i, to };
    i = to;
  }
  const from = start + first * 60;
  const to = Math.min(end, start + (last + 1) * 60);
  if (rest.to - rest.from < 4) return [{ start: from, end: to }];
  return [{ start: from, end: start + rest.from * 60 }, { start: start + rest.to * 60, end: to }];
}

/** Whether the team seems to attack right to left: the player who stays furthest from halfway is the keeper. */
export function backwards(players: PlayerReport[]) {
  const most = Math.max(...players.map((p) => p.minutes));
  const keeper = players.filter((p) => p.minutes > most / 2).sort((a, b) => Math.abs(b.mean.x) - Math.abs(a.mean.x))[0];
  return !!keeper && keeper.mean.x > 0;
}

/** The table as a spreadsheet file. */
export function toCsv(players: PlayerReport[]) {
  const cell = (v: string) => `"${v.replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  const rows = players.map((p) =>
    [cell(p.name), p.minutes.toFixed(0), p.distance.toFixed(0), p.perMinute.toFixed(0), p.highSpeed.toFixed(0), p.sprints, (p.topSpeed * 3.6).toFixed(1), p.fade === null ? "" : (p.fade * 100).toFixed(0)].join(","),
  );
  return ["player,minutes,distance_m,metres_per_minute,high_speed_m,sprints,top_speed_kmh,second_half_change_percent", ...rows].join("\r\n") + "\r\n";
}
