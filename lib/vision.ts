/* Computer-vision helpers for the in-browser Video Lab. */

export type Box = { x: number; y: number; w: number; h: number; score: number; cls: string };
export type Mat3 = number[]; // row-major 3x3

/** Solve homography mapping src[i] -> dst[i] (4 point pairs) via DLT + Gaussian elimination. */
export function homography(src: [number, number][], dst: [number, number][]): Mat3 | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-10) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const h = M.map((r, i) => r[n] / r[i]);
  return [...h, 1];
}

export function applyH(H: Mat3, x: number, y: number): [number, number] {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function invert3(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
  return inv.map((v) => v / det);
}

export function iou(a: Box, b: Box) {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

export function nms(boxes: Box[], thr = 0.45): Box[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const keep: Box[] = [];
  for (const bx of sorted) if (keep.every((k) => iou(k, bx) < thr)) keep.push(bx);
  return keep;
}

export function kmeans(pts: number[][], k: number, iters = 15, init?: number[][]): { centers: number[][]; labels: number[]; sizes: number[] } {
  if (pts.length < k) return { centers: pts.slice(), labels: pts.map((_, i) => i), sizes: pts.map(() => 1) };
  const dim = pts[0].length;
  let centers = init?.length === k ? init.map((c) => c.slice()) : [];
  if (!centers.length) {
    // k-means++ init
    centers.push(pts[Math.floor(Math.random() * pts.length)].slice());
    while (centers.length < k) {
      const d = pts.map((p) => Math.min(...centers.map((c) => dist2(p, c))));
      const tot = d.reduce((a, b) => a + b, 0) || 1;
      let r = Math.random() * tot, idx = 0;
      while (r > d[idx] && idx < d.length - 1) { r -= d[idx]; idx++; }
      centers.push(pts[idx].slice());
    }
  }
  let labels = new Array(pts.length).fill(0);
  for (let it = 0; it < iters; it++) {
    labels = pts.map((p) => nearest(p, centers));
    const sums = centers.map(() => new Array(dim).fill(0));
    const cnt = centers.map(() => 0);
    pts.forEach((p, i) => { cnt[labels[i]]++; p.forEach((v, j) => (sums[labels[i]][j] += v)); });
    centers = centers.map((c, ci) => (cnt[ci] ? sums[ci].map((s) => s / cnt[ci]) : c));
  }
  const sizes = centers.map((_, ci) => labels.filter((l) => l === ci).length);
  return { centers, labels, sizes };
}

export const dist2 = (a: number[], b: number[]) => a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0);
export const nearest = (p: number[], cs: number[][]) => {
  let best = 0, bd = Infinity;
  cs.forEach((c, i) => { const d = dist2(p, c); if (d < bd) { bd = d; best = i; } });
  return best;
};

export function hullArea(pts: [number, number][]) {
  if (pts.length < 3) return 0;
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  const h = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let a = 0;
  for (let i = 0; i < h.length; i++) { const j = (i + 1) % h.length; a += h[i][0] * h[j][1] - h[j][0] * h[i][1]; }
  return Math.abs(a) / 2;
}

/** Estimate a formation string ("4-4-2") from outfield depth values (0 = own goal). */
export function formationFromDepths(depths: number[]): string | null {
  if (depths.length < 8) return null;
  const pts = depths.map((d) => [d]);
  let best: { centers: number[][]; sizes: number[] } | null = null;
  let bestScore = Infinity;
  for (let trial = 0; trial < 4; trial++) {
    const km = kmeans(pts, 3, 12);
    const score = pts.reduce((s, p) => s + Math.min(...km.centers.map((c) => dist2(p, c))), 0);
    if (score < bestScore) { bestScore = score; best = km; }
  }
  if (!best) return null;
  const order = best.centers.map((c, i) => ({ c: c[0], n: best!.sizes[i] })).sort((a, b) => a.c - b.c);
  if (order.some((o) => o.n === 0)) return null;
  return order.map((o) => o.n).join("-");
}

/** Fraction of "grass green" pixels in an RGBA buffer region (stride sampling). */
export function greenFraction(data: Uint8ClampedArray, W: number, x0: number, y0: number, x1: number, y1: number, stride = 2) {
  let g = 0, n = 0;
  const xa = Math.max(0, Math.floor(x0)), xb = Math.min(W - 1, Math.floor(x1));
  const H = data.length / 4 / W;
  const ya = Math.max(0, Math.floor(y0)), yb = Math.min(H - 1, Math.floor(y1));
  for (let y = ya; y <= yb; y += stride) for (let x = xa; x <= xb; x += stride) {
    const i = (y * W + x) * 4;
    const r = data[i], gg = data[i + 1], b = data[i + 2];
    if (gg > r + 12 && gg > b + 8 && gg > 50) g++;
    n++;
  }
  return n ? g / n : 0;
}

/** Mean non-grass colour of a torso region. Returns null if too few non-grass pixels. */
export function torsoColor(data: Uint8ClampedArray, W: number, bx: Box): number[] | null {
  const x0 = bx.x + bx.w * 0.25, x1 = bx.x + bx.w * 0.75;
  const y0 = bx.y + bx.h * 0.18, y1 = bx.y + bx.h * 0.5;
  let r = 0, g = 0, b = 0, n = 0;
  const H = data.length / 4 / W;
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, x1); x++) {
    const i = (y * W + x) * 4;
    const R = data[i], G = data[i + 1], B = data[i + 2];
    if (G > R + 12 && G > B + 8) continue; // grass
    r += R; g += G; b += B; n++;
  }
  if (n < 4) return null;
  return [r / n, g / n, b / n];
}

export const rgb = (c: number[]) => `rgb(${c.map((v) => Math.round(v)).join(",")})`;
