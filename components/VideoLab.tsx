"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pitch } from "./Pitch";
import { SLOT_XY } from "@/lib/insights";
import { SB_EVENTS, SB_LINEUPS, applyNicknames, ballAt, ballTrack, eventIndexAt, parseEvents, type Ev, type MatchMeta } from "@/lib/replay";
import {
  type Box, type Mat3, applyH, formationFromDepths, greenFraction, homography, hullArea, invert3, kmeans, nearest, dist2, nms, rgb, torsoColor,
} from "@/lib/vision";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Detector = { detect: (img: HTMLCanvasElement, max?: number, minScore?: number) => Promise<{ bbox: number[]; class: string; score: number }[]> };

const SAMPLE = {
  title: "Ajax v FC Utrecht, Eredivisie, Dec 2024 (fan footage from the stands)",
  credit: "by FCUFAN via Wikimedia Commons, CC BY 3.0",
  page: "https://commons.wikimedia.org/wiki/File:Ajax_v_Utrecht_Dec_2024_edited.webm",
  sources: {
    "480p": "https://upload.wikimedia.org/wikipedia/commons/transcoded/3/3e/Ajax_v_Utrecht_Dec_2024_edited.webm/Ajax_v_Utrecht_Dec_2024_edited.webm.480p.vp9.webm",
    "1080p": "https://upload.wikimedia.org/wikipedia/commons/transcoded/3/3e/Ajax_v_Utrecht_Dec_2024_edited.webm/Ajax_v_Utrecht_Dec_2024_edited.webm.1080p.vp9.webm",
  },
  start: 400,
};

const PRESETS: Record<string, { label: string; pts: [number, number][] }> = {
  full: { label: "Whole pitch: the 4 corner flags", pts: [[0, 0], [120, 0], [120, 80], [0, 80]] },
  leftBox: { label: "Left penalty area: its 4 corners", pts: [[0, 18], [18, 18], [18, 62], [0, 62]] },
  rightBox: { label: "Right penalty area: its 4 corners", pts: [[102, 18], [120, 18], [120, 62], [102, 62]] },
  leftHalf: { label: "Left half: corner flags + halfway line ends", pts: [[0, 0], [60, 0], [60, 80], [0, 80]] },
  rightHalf: { label: "Right half: halfway line ends + corner flags", pts: [[60, 0], [120, 0], [120, 80], [60, 80]] },
};
const CLICK_ORDER = ["top-left", "top-right", "bottom-right", "bottom-left"];

type Track = { id: number; x: number; y: number; team: number; votes: number[]; last: number; trail: [number, number][] };
type TeamStat = { cx: number; cy: number; width: number; depth: number; area: number; line: number | null; n: number };
type Sample = { t: number; A: TeamStat | null; B: TeamStat | null; poss: number | null };

function teamStat(pts: [number, number][], attacksRight: boolean): TeamStat | null {
  if (pts.length < 4) return null;
  const xs = pts.map((p) => p[0]).sort((a, b) => a - b), ys = pts.map((p) => p[1]).sort((a, b) => a - b);
  const q = (arr: number[], f: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(f * (arr.length - 1))))];
  // last defensive line = 2nd-deepest outfield player (deepest is usually the keeper)
  const depthSorted = attacksRight ? xs : [...xs].reverse();
  const line = pts.length >= 7 ? depthSorted[1] : null;
  return {
    cx: xs.reduce((a, b) => a + b, 0) / xs.length,
    cy: ys.reduce((a, b) => a + b, 0) / ys.length,
    width: q(ys, 0.9) - q(ys, 0.1),
    depth: q(xs, 0.9) - q(xs, 0.1),
    area: hullArea(pts),
    line,
    n: pts.length,
  };
}

export function VideoLab({ auto = "demo" }: { auto?: "demo" | "real" }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const work = useRef<HTMLCanvasElement | null>(null);
  const tile = useRef<HTMLCanvasElement | null>(null);
  const model = useRef<Detector | null>(null);
  const busy = useRef(false);
  const tracks = useRef<Track[]>([]);
  const nextId = useRef(1);
  const colorBuf = useRef<number[][]>([]);
  const teamCenters = useRef<number[][] | null>(null);
  const heat = useRef({ A: new Array(96).fill(0), B: new Array(96).fill(0) });
  const forms = useRef<{ A: Record<string, number>; B: Record<string, number> }>({ A: {}, B: {} });
  const timeline = useRef<Sample[]>([]);
  const possCount = useRef({ A: 0, B: 0 });
  const lastSampleT = useRef(-1);
  const frameCount = useRef(0);

  const [src, setSrc] = useState<string | null>(null);
  const [srcLabel, setSrcLabel] = useState("");
  const [isSample, setIsSample] = useState(false);
  const [quality, setQuality] = useState<"480p" | "1080p">("480p");
  const [modelState, setModelState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [modelBase, setModelBase] = useState<"lite_mobilenet_v2" | "mobilenet_v2">("lite_mobilenet_v2");
  const [analyzing, setAnalyzing] = useState(true);
  const [tiles, setTiles] = useState(2);
  const [urlInput, setUrlInput] = useState("");
  const [error, setError] = useState("");
  const [names, setNames] = useState(["Team A", "Team B"]);
  const [attacksRight, setAttacksRight] = useState(true);
  const [calib, setCalib] = useState<{ preset: string; clicks: [number, number][]; H: Mat3 | null; active: boolean }>({ preset: "full", clicks: [], H: null, active: false });
  const [, force] = useState(0);
  const [live, setLive] = useState<{ fps: number; persons: number; onPitch: number; wide: boolean; teamCols: number[][] | null; snapshot: Track[]; ball: [number, number] | null }>({ fps: 0, persons: 0, onPitch: 0, wide: false, teamCols: null, snapshot: [], ball: null });
  const [showHeat, setShowHeat] = useState(false);

  const resetAnalysis = useCallback(() => {
    tracks.current = []; colorBuf.current = []; teamCenters.current = null; nextId.current = 1;
    heat.current = { A: new Array(96).fill(0), B: new Array(96).fill(0) };
    forms.current = { A: {}, B: {} }; timeline.current = []; possCount.current = { A: 0, B: 0 }; lastSampleT.current = -1;
    force((x) => x + 1);
  }, []);

  const loading = useRef(false);
  const loadModel = useCallback(async (base: "lite_mobilenet_v2" | "mobilenet_v2" = modelBase, force = false) => {
    if ((model.current && !force) || loading.current) return;
    loading.current = true;
    setModelState("loading");
    try {
      const tf = await import("@tensorflow/tfjs");
      await tf.ready();
      const coco = await import("@tensorflow-models/coco-ssd");
      model.current = (await coco.load({ base })) as unknown as Detector;
      loading.current = false;
      setModelState("ready");
    } catch (e) {
      console.error(e);
      loading.current = false;
      setModelState("error");
    }
  }, [modelBase]);

  const loadSample = (q: "480p" | "1080p" = quality) => {
    resetAnalysis();
    setDemo(false);
    setIsSample(true);
    setSrc(SAMPLE.sources[q]);
    setSrcLabel(SAMPLE.title);
    setNames(["Ajax", "FC Utrecht"]);
    setError("");
    loadModel();
  };

  const onFile = (f: File | undefined) => {
    if (!f) return;
    resetAnalysis();
    setDemo(false);
    setIsSample(false);
    setSrc(URL.createObjectURL(f));
    setSrcLabel(f.name);
    setNames(["Team A", "Team B"]);
    setError("");
    loadModel();
  };

  const onUrl = () => {
    const u = urlInput.trim();
    if (!u) return;
    if (/youtube\.com|youtu\.be|vimeo\.com|twitch\.tv/.test(u)) {
      setError("Streaming sites like YouTube don't let a web page read their video frames, so they can't be analysed in the browser. Download the clip (if you have the rights) and upload the file instead, or paste a direct .mp4/.webm link.");
      return;
    }
    resetAnalysis();
    setDemo(false);
    setIsSample(false);
    setSrc(u);
    setSrcLabel(u.split("/").pop() ?? u);
    setError("");
    loadModel();
  };

  useEffect(() => {
    if (auto === "real") loadSample(); else loadDemo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);

  // ---- shared analytics: one sample of team shape / possession / heat / formation
  const sampleMetrics = (vt: number, ball: [number, number] | null, visible: Track[], possOverride: number | null) => {
    if (vt - lastSampleT.current <= 0.5 && vt >= lastSampleT.current) return;
    lastSampleT.current = vt;
    const A = visible.filter((tr) => tr.team === 0).map((tr) => [tr.x, tr.y] as [number, number]);
    const B = visible.filter((tr) => tr.team === 1).map((tr) => [tr.x, tr.y] as [number, number]);
    let poss: number | null = possOverride;
    if (poss == null && ball) {
      let bd = 6 * 6;
      visible.forEach((tr) => { const d = (tr.x - ball[0]) ** 2 + (tr.y - ball[1]) ** 2; if (d < bd && tr.team >= 0) { bd = d; poss = tr.team; } });
    }
    if (poss === 0) possCount.current.A++; else if (poss === 1) possCount.current.B++;
    timeline.current.push({ t: vt, A: teamStat(A, attacksRight), B: teamStat(B, !attacksRight), poss });
    if (timeline.current.length > 2400) timeline.current.shift();
    const bin = (p: [number, number]) => Math.min(7, Math.max(0, Math.floor(p[1] / 10))) * 12 + Math.min(11, Math.max(0, Math.floor(p[0] / 10)));
    A.forEach((p) => heat.current.A[bin(p)]++);
    B.forEach((p) => heat.current.B[bin(p)]++);
    const fA = formationFromDepths(A.map((p) => (attacksRight ? p[0] : 120 - p[0])).sort((a, b) => a - b).slice(1));
    const fB = formationFromDepths(B.map((p) => (attacksRight ? 120 - p[0] : p[0])).sort((a, b) => a - b).slice(1));
    if (fA && A.length >= 9) forms.current.A[fA] = (forms.current.A[fA] ?? 0) + 1;
    if (fB && B.length >= 9) forms.current.B[fB] = (forms.current.B[fB] ?? 0) + 1;
  };
  const sampleRef = useRef(sampleMetrics);
  sampleRef.current = sampleMetrics;

  // ---- simulated tracking demo (real El Clásico ball path + formation-based player model)
  const demoCanvas = useRef<HTMLCanvasElement>(null);
  const [demo, setDemo] = useState(false);
  const [demoPlaying, setDemoPlaying] = useState(true);
  const demoData = useRef<{ events: Ev[]; track: ReturnType<typeof ballTrack>; slots: { team: 0 | 1; pos: string; num: number }[]; meta: MatchMeta } | null>(null);
  const demoState = useRef<{ t: number; pos: [number, number][] }>({ t: 0, pos: [] });
  const [demoStatus, setDemoStatus] = useState("");

  const loadDemo = async () => {
    resetAnalysis();
    setSrc(null); setIsSample(false); setDemo(true); setError("");
    setNames(["Barcelona", "Real Madrid"]); setAttacksRight(true);
    teamCenters.current = [[165, 0, 68], [235, 235, 240], [30, 30, 30]];
    setDemoStatus("Loading El Clásico event data…");
    try {
      const meta: MatchMeta = { id: 267533, date: "2016-04-02", comp: "La Liga", home: "Barcelona", away: "Real Madrid", hid: 217, aid: 220, hs: 1, as: 2 };
      const [raw, lu] = await Promise.all([fetch(SB_EVENTS(meta.id)).then((r) => r.json()), fetch(SB_LINEUPS(meta.id)).then((r) => r.json()).catch(() => [])]);
      const parsed = parseEvents(applyNicknames(raw, lu), meta);
      const slots: { team: 0 | 1; pos: string; num: number }[] = [];
      ([meta.hid, meta.aid] as const).forEach((tid, k) => parsed.lineups[tid]?.players.forEach((p) => slots.push({ team: k as 0 | 1, pos: p.pos, num: p.num })));
      demoData.current = { events: parsed.events, track: ballTrack(parsed.events), slots, meta };
      const kick = parsed.events.find((e) => e.minute >= 53);
      demoState.current = { t: kick?.t ?? 0, pos: [] };
      setDemoStatus("");
      setDemoPlaying(true);
    } catch {
      setDemoStatus("Couldn't load the demo data. Check your connection.");
    }
  };

  useEffect(() => {
    if (!demo) return;
    let stop = false;
    const tick = () => {
      if (stop) return;
      const D = demoData.current, cv = demoCanvas.current;
      if (D && cv) {
        const st = demoState.current;
        if (demoPlaying) st.t += 0.05 * 3; // 3x real time
        const ball = ballAt(D.track, st.t);
        const idx = eventIndexAt(D.events, st.t);
        const ev = idx >= 0 ? D.events[idx] : null;
        const possTeam = ev?.raw?.possession_team?.id === D.meta.hid ? 0 : ev ? 1 : 0;
        const targets: [number, number][] = D.slots.map((sl, i) => {
          const [sx0, sy] = SLOT_XY[sl.pos] ?? [30, 40];
          const sx = sx0 + (sl.pos.includes("Defensive Midfield") ? 5 : 0);
          const own = sl.team === possTeam;
          const bx = sl.team === 0 ? ball.x : 120 - ball.x;
          const by = sl.team === 0 ? ball.y : 80 - ball.y;
          const k = own ? 1.05 : 0.78, w = own ? 1.0 : 0.78;
          const anchor = Math.min(Math.max(bx - (own ? 28 : 38), 6), 62);
          let x = sl.pos === "Goalkeeper" ? Math.max(4, anchor * 0.22 + 3) : anchor + (sx - 15) * k;
          let y = 40 + (sy - 40) * w + (by - 40) * (own ? 0.22 : 0.32);
          x += Math.sin(st.t * 0.35 + i * 1.7) * 1.4; y += Math.cos(st.t * 0.3 + i * 2.3) * 1.4;
          x = Math.min(Math.max(x, 1), 119); y = Math.min(Math.max(y, 2), 78);
          return sl.team === 0 ? [x, y] : [120 - x, 80 - y];
        });
        // ball carrier: nearest player of team in possession snaps to the ball
        let best = -1, bd = Infinity;
        targets.forEach((p, i) => { if (D.slots[i].team !== possTeam) return; const d = (p[0] - ball.x) ** 2 + (p[1] - ball.y) ** 2; if (d < bd) { bd = d; best = i; } });
        if (best >= 0) targets[best] = [ball.x - (possTeam === 0 ? 1.2 : -1.2), ball.y];
        st.pos = targets.map((p, i) => (st.pos[i] ? [st.pos[i][0] + (p[0] - st.pos[i][0]) * 0.12, st.pos[i][1] + (p[1] - st.pos[i][1]) * 0.12] : p));
        // feed the shared analytics as if it came from a calibrated tracker
        tracks.current = st.pos.map((p, i) => ({ id: i + 1, x: p[0], y: p[1], team: D.slots[i].team, votes: [0, 0], last: st.t, trail: [] }));
        sampleRef.current(st.t, [ball.x, ball.y], tracks.current, possTeam);
        // render the simulated tactical camera
        const ctx = cv.getContext("2d")!;
        const W = (cv.width = 1280), H = (cv.height = 720);
        const m = 40, sx = (W - 2 * m) / 120, sy = (H - 2 * m) / 80;
        const X = (x: number) => m + x * sx, Y = (y: number) => m + y * sy;
        ctx.fillStyle = "#14532d"; ctx.fillRect(0, 0, W, H);
        for (let i = 0; i < 12; i++) { ctx.fillStyle = i % 2 ? "#166534" : "#15803d"; ctx.fillRect(X(i * 10), Y(0), 10 * sx, 80 * sy); }
        ctx.strokeStyle = "rgba(255,255,255,.75)"; ctx.lineWidth = 2.5;
        ctx.strokeRect(X(0), Y(0), 120 * sx, 80 * sy);
        ctx.beginPath(); ctx.moveTo(X(60), Y(0)); ctx.lineTo(X(60), Y(80)); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(X(60), Y(40), 10 * sx, 10 * sy, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeRect(X(0), Y(18), 18 * sx, 44 * sy); ctx.strokeRect(X(102), Y(18), 18 * sx, 44 * sy);
        ctx.strokeRect(X(0), Y(30), 6 * sx, 20 * sy); ctx.strokeRect(X(114), Y(30), 6 * sx, 20 * sy);
        st.pos.forEach((p, i) => {
          const sl = D.slots[i];
          ctx.fillStyle = "rgba(0,0,0,.35)"; ctx.beginPath(); ctx.ellipse(X(p[0]) + 4, Y(p[1]) + 6, 16, 8, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = sl.team === 0 ? (sl.pos === "Goalkeeper" ? "#f59e0b" : "#a50044") : (sl.pos === "Goalkeeper" ? "#22c55e" : "#f1f5f9");
          ctx.strokeStyle = sl.team === 0 ? "#004d98" : "#94a3b8"; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(X(p[0]), Y(p[1]), 16, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = sl.team === 0 ? "#fff" : "#0f172a"; ctx.font = "bold 15px sans-serif"; ctx.textAlign = "center"; ctx.fillText(String(sl.num), X(p[0]), Y(p[1]) + 5);
        });
        ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(X(ball.x), Y(ball.y), 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = "rgba(6,8,12,.8)"; ctx.fillRect(14, 8, 560, 42);
        ctx.fillStyle = "#c6f432"; ctx.font = "bold 22px sans-serif"; ctx.textAlign = "left";
        ctx.fillText(`SIMULATED FEED · ${ev ? `${ev.minute}:${String(ev.second).padStart(2, "0")}` : "0:00"} · Barcelona v Real Madrid`, 26, 37);
        setLive({ fps: 20, persons: 22, onPitch: 22, wide: true, teamCols: teamCenters.current, snapshot: tracks.current, ball: [ball.x, ball.y] });
      }
      setTimeout(tick, 50);
    };
    tick();
    return () => { stop = true; };
  }, [demo, demoPlaying]);

  // seek sample to a good wide-angle start
  const onLoaded = () => {
    const v = videoRef.current;
    if (!v) return;
    if (isSample && v.currentTime < 1) v.currentTime = SAMPLE.start;
    v.play().catch(() => {});
  };

  // main processing loop
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;
    let stop = false;
    let lastRun = 0;
    let fpsT = performance.now(), fpsN = 0, fps = 0;
    if (!work.current) work.current = document.createElement("canvas");
    if (!tile.current) tile.current = document.createElement("canvas");

    const loop = async () => {
      if (stop) return;
      const now = performance.now();
      if (analyzing && model.current && !busy.current && !v.paused && v.readyState >= 2 && now - lastRun > 90) {
        lastRun = now;
        busy.current = true;
        try {
          await processFrame();
          fpsN++;
          if (now - fpsT > 1000) { fps = (fpsN * 1000) / (now - fpsT); fpsN = 0; fpsT = now; }
        } catch (e: any) {
          if (String(e?.message ?? e).includes("tainted") || e?.name === "SecurityError") {
            setError("This video's server doesn't allow analysis (CORS). Upload the file directly instead.");
            setAnalyzing(false);
          } else console.error(e);
        }
        busy.current = false;
      }
      drawOverlay();
      setTimeout(loop, 33);
    };

    const processFrame = async () => {
      const W0 = v.videoWidth, H0 = v.videoHeight;
      if (!W0) return;
      const scale = Math.min(1, 1280 / W0);
      const W = Math.round(W0 * scale), H = Math.round(H0 * scale);
      const c = work.current!;
      c.width = W; c.height = H;
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(v, 0, 0, W, H);
      const img = ctx.getImageData(0, 0, W, H).data;
      const wide = greenFraction(img, W, 0, 0, W, H, 6) > 0.22;
      // detection (optionally tiled for small, distant players)
      const dets: Box[] = [];
      const t = tile.current!;
      const regions: [number, number, number, number][] = [];
      if (tiles === 1) regions.push([0, 0, W, H]);
      else {
        const ov = 0.12, tw = W / 2, th = H / 2;
        for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
          const x0 = Math.max(0, gx * tw - tw * ov), y0 = Math.max(0, gy * th - th * ov);
          regions.push([x0, y0, Math.min(W, (gx + 1) * tw + tw * ov) - x0, Math.min(H, (gy + 1) * th + th * ov) - y0]);
        }
      }
      for (const [rx, ry, rw, rh] of regions) {
        t.width = Math.round(rw); t.height = Math.round(rh);
        t.getContext("2d")!.drawImage(c, rx, ry, rw, rh, 0, 0, t.width, t.height);
        const out = await model.current!.detect(t, 60, 0.28);
        for (const d of out) {
          if (d.class !== "person" && d.class !== "sports ball") continue;
          dets.push({ x: d.bbox[0] + rx, y: d.bbox[1] + ry, w: d.bbox[2], h: d.bbox[3], score: d.score, cls: d.class });
        }
      }
      const persons = nms(dets.filter((d) => d.cls === "person"));
      const balls = nms(dets.filter((d) => d.cls === "sports ball"));
      // keep people standing on grass with plausible size
      const onPitch = persons.filter((b) => b.h < H * 0.4 && greenFraction(img, W, b.x - b.w * 0.3, b.y + b.h * 0.85, b.x + b.w * 1.3, b.y + b.h + b.h * 0.25, 1) > 0.3);
      // jersey colours -> team model
      const cols = onPitch.map((b) => torsoColor(img, W, b));
      cols.forEach((cc) => cc && colorBuf.current.push(cc));
      if (colorBuf.current.length > 900) colorBuf.current.splice(0, colorBuf.current.length - 900);
      frameCount.current++;
      if (colorBuf.current.length >= 40 && (!teamCenters.current || frameCount.current % 25 === 0)) {
        const km = kmeans(colorBuf.current, 3, 12, teamCenters.current ? [...teamCenters.current] : undefined);
        const order = km.sizes.map((n, i) => ({ n, i })).sort((a, b) => b.n - a.n).map((o) => o.i);
        let centers = order.map((i) => km.centers[i]);
        // keep team identities stable between re-fits
        if (teamCenters.current) {
          const prev = teamCenters.current;
          if (dist2(centers[0], prev[1]) + dist2(centers[1], prev[0]) < dist2(centers[0], prev[0]) + dist2(centers[1], prev[1])) centers = [centers[1], centers[0], centers[2]];
        }
        teamCenters.current = centers;
      }
      // map to pitch coordinates
      const toPitch = (px: number, py: number): [number, number] => {
        if (calib.H) {
          const p = applyH(calib.H, px / scale, py / scale);
          return [Math.min(Math.max(p[0], -5), 125), Math.min(Math.max(p[1], -5), 85)];
        }
        return [(px / W) * 120, (py / H) * 80];
      };
      const obs = onPitch.map((b, i) => {
        const [x, y] = toPitch(b.x + b.w / 2, b.y + b.h);
        let team = -1;
        if (teamCenters.current && cols[i]) {
          const k = nearest(cols[i]!, teamCenters.current);
          team = k < 2 ? k : -1;
        }
        return { x, y, team, box: b };
      });
      // tracking (greedy nearest neighbour)
      const vt = v.currentTime;
      const used = new Set<number>();
      for (const o of obs) {
        let best = -1, bd = 8 * 8;
        tracks.current.forEach((tr, ti) => {
          if (used.has(ti)) return;
          const d = (tr.x - o.x) ** 2 + (tr.y - o.y) ** 2;
          if (d < bd) { bd = d; best = ti; }
        });
        if (best >= 0) {
          used.add(best);
          const tr = tracks.current[best];
          tr.x = tr.x * 0.4 + o.x * 0.6; tr.y = tr.y * 0.4 + o.y * 0.6; tr.last = vt;
          if (o.team >= 0) tr.votes[o.team]++;
          tr.team = tr.votes[0] + tr.votes[1] < 2 ? o.team : tr.votes[0] >= tr.votes[1] ? 0 : 1;
          tr.trail.push([tr.x, tr.y]); if (tr.trail.length > 25) tr.trail.shift();
        } else {
          tracks.current.push({ id: nextId.current++, x: o.x, y: o.y, team: o.team, votes: [o.team === 0 ? 1 : 0, o.team === 1 ? 1 : 0], last: vt, trail: [[o.x, o.y]] });
          used.add(tracks.current.length - 1);
        }
      }
      tracks.current = tracks.current.filter((tr) => vt - tr.last < 1.2 && vt >= tr.last - 0.5);
      (obs as any).boxesForOverlay = true;
      overlayState.current = { boxes: obs.map((o) => ({ ...o.box, team: o.team })), balls, W, H };
      const ball = balls.length ? toPitch(balls[0].x + balls[0].w / 2, balls[0].y + balls[0].h / 2) : null;

      // metrics sample
      if (wide) sampleRef.current(vt, ball, tracks.current.filter((tr) => vt - tr.last < 0.3), null);
      setLive({ fps, persons: persons.length, onPitch: onPitch.length, wide, teamCols: teamCenters.current, snapshot: tracks.current.map((tr) => ({ ...tr, trail: [...tr.trail] })), ball });
    };

    const drawOverlay = () => {
      const cv = overlayRef.current;
      if (!cv || !v.videoWidth) return;
      const r = v.getBoundingClientRect();
      if (cv.width !== Math.round(r.width) || cv.height !== Math.round(r.height)) { cv.width = Math.round(r.width); cv.height = Math.round(r.height); }
      const ctx = cv.getContext("2d")!;
      ctx.clearRect(0, 0, cv.width, cv.height);
      // letterbox-aware scale
      const vr = v.videoWidth / v.videoHeight, cr = cv.width / cv.height;
      const dw = vr > cr ? cv.width : cv.height * vr, dh = vr > cr ? cv.width / vr : cv.height;
      const ox = (cv.width - dw) / 2, oy = (cv.height - dh) / 2;
      const st = overlayState.current;
      if (st && analyzing) {
        const sx = dw / st.W, sy = dh / st.H;
        const cols = teamCenters.current;
        for (const b of st.boxes) {
          const col = b.team >= 0 && cols ? rgb(cols[b.team]) : "rgba(255,255,255,.6)";
          ctx.strokeStyle = b.team === 0 ? "#c6f432" : b.team === 1 ? "#22d3ee" : "rgba(255,255,255,.55)";
          ctx.lineWidth = 2;
          ctx.strokeRect(ox + b.x * sx, oy + b.y * sy, b.w * sx, b.h * sy);
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.ellipse(ox + (b.x + b.w / 2) * sx, oy + (b.y + b.h) * sy, Math.max(4, b.w * sx * 0.6), 3, 0, 0, Math.PI * 2); ctx.fill();
        }
        for (const b of st.balls) {
          ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(ox + (b.x + b.w / 2) * sx, oy + (b.y + b.h / 2) * sy, Math.max(6, b.w * sx), 0, Math.PI * 2); ctx.stroke();
        }
      }
      // calibration overlay
      if (calib.H) {
        const inv = invert3(calib.H);
        if (inv) {
          const P = (x: number, y: number) => { const [a, b] = applyH(inv, x, y); return [ox + a * (dw / v.videoWidth), oy + b * (dh / v.videoHeight)]; };
          ctx.strokeStyle = "rgba(198,244,50,.55)"; ctx.lineWidth = 1.5;
          const seg = (pts: [number, number][]) => { ctx.beginPath(); pts.forEach(([x, y], i) => { const [a, b] = P(x, y); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); }); ctx.stroke(); };
          seg([[0, 0], [120, 0], [120, 80], [0, 80], [0, 0]]); seg([[60, 0], [60, 80]]);
          seg([[0, 18], [18, 18], [18, 62], [0, 62]]); seg([[120, 18], [102, 18], [102, 62], [120, 62]]);
        }
      }
      if (calib.active) {
        ctx.fillStyle = "#c6f432";
        calib.clicks.forEach(([x, y], i) => {
          const a = ox + x * (dw / v.videoWidth), b = oy + y * (dh / v.videoHeight);
          ctx.beginPath(); ctx.arc(a, b, 6, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#06080c"; ctx.font = "bold 10px sans-serif"; ctx.fillText(String(i + 1), a - 3, b + 3); ctx.fillStyle = "#c6f432";
        });
      }
    };

    setTimeout(loop, 33);
    return () => { stop = true; };
  }, [src, analyzing, tiles, calib, attacksRight]);

  const overlayState = useRef<{ boxes: (Box & { team: number })[]; balls: Box[]; W: number; H: number } | null>(null);

  const onOverlayClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!calib.active) return;
    const v = videoRef.current!, cv = overlayRef.current!;
    const r = cv.getBoundingClientRect();
    const vr = v.videoWidth / v.videoHeight, cr = r.width / r.height;
    const dw = vr > cr ? r.width : r.height * vr, dh = vr > cr ? r.width / vr : r.height;
    const ox = (r.width - dw) / 2, oy = (r.height - dh) / 2;
    const x = ((e.clientX - r.left - ox) / dw) * v.videoWidth, y = ((e.clientY - r.top - oy) / dh) * v.videoHeight;
    const clicks = [...calib.clicks, [x, y] as [number, number]];
    if (clicks.length === 4) {
      const H = homography(clicks, PRESETS[calib.preset].pts);
      setCalib({ ...calib, clicks, H, active: false });
      resetAnalysis();
    } else setCalib({ ...calib, clicks });
  };

  // ------- aggregates for the dashboard
  const tl = timeline.current;
  const agg = (k: "A" | "B") => {
    const xs = tl.map((s) => s[k]).filter(Boolean) as TeamStat[];
    if (!xs.length) return null;
    const m = (f: (s: TeamStat) => number | null) => { const v = xs.map(f).filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const fm = Object.entries(forms.current[k]).sort((a, b) => b[1] - a[1])[0];
    return { cx: m((s) => s.cx)!, width: m((s) => s.width)!, depth: m((s) => s.depth)!, area: m((s) => s.area)!, line: m((s) => s.line), n: m((s) => s.n)!, formation: fm?.[0] ?? null, formShare: fm ? fm[1] / Object.values(forms.current[k]).reduce((a, b) => a + b, 0) : 0, samples: xs.length };
  };
  const A = agg("A"), B = agg("B");
  const totalPoss = possCount.current.A + possCount.current.B;
  const metric = !!calib.H || demo;
  const units = metric ? "m" : "% of view";
  const toM = (v: number, axis: "x" | "y") => (metric ? v * (axis === "x" ? 105 / 120 : 68 / 80) : (v / (axis === "x" ? 120 : 80)) * 100);

  const insights: string[] = [];
  if (A && B) {
    const higher = attacksRight ? (A.cx > 120 - B.cx ? 0 : 1) : (120 - A.cx > B.cx ? 0 : 1);
    insights.push(`${names[higher]} hold the higher block: their team shape sits further up the pitch on average.`);
    const wider = A.width > B.width ? 0 : 1;
    insights.push(`${names[wider]} play wider (${toM(Math.max(A.width, B.width), "y").toFixed(0)} vs ${toM(Math.min(A.width, B.width), "y").toFixed(0)} ${units} between their widest players).`);
    const compact = A.area < B.area ? 0 : 1;
    insights.push(`${names[compact]} are the more compact side out of possession, which makes them harder to play through between the lines.`);
    if (A.formation && A.formShare > 0.25) insights.push(`${names[0]} most often line up like a ${A.formation} (${(A.formShare * 100).toFixed(0)}% of readable frames).`);
    if (B.formation && B.formShare > 0.25) insights.push(`${names[1]} most often line up like a ${B.formation} (${(B.formShare * 100).toFixed(0)}% of readable frames).`);
    if (totalPoss >= 10) insights.push(`Ball-proximity possession estimate: ${names[0]} ${((possCount.current.A / totalPoss) * 100).toFixed(0)}%, ${names[1]} ${((possCount.current.B / totalPoss) * 100).toFixed(0)}%.`);
    if (metric && A.line != null && B.line != null) {
      const la = attacksRight ? A.line : 120 - A.line, lb = attacksRight ? 120 - B.line : B.line;
      insights.push(`Defensive line height: ${names[0]} ${toM(la, "x").toFixed(0)} m from their goal, ${names[1]} ${toM(lb, "x").toFixed(0)} m. ${la > lb ? names[0] : names[1]} leave more space in behind.`);
    }
  }

  const download = () => {
    const report = { source: srcLabel, calibrated: !!calib.H, teams: names, attacksRight, summary: { A, B, possession: possCount.current }, formations: forms.current, heatmaps: heat.current, timeline: tl };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "gameplan-video-report.json"; a.click();
  };

  const teamColor = (k: number) => (k === 0 ? "var(--accent)" : "var(--accent2)");
  const kit = (k: number) => (live.teamCols ? rgb(live.teamCols[k]) : "transparent");

  return (
    <div className="space-y-5">
      {/* Source picker */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button onClick={loadDemo} className={`group rounded-2xl border bg-panel p-5 text-left transition hover:border-accent ${demo ? "border-accent" : "border-accent/50"}`}>
          <div className="text-xs font-semibold uppercase tracking-widest text-accent">▶ Instant demo</div>
          <div className="font-display mt-2 font-semibold group-hover:text-accent">El Clásico tracking feed</div>
          <p className="mt-1 text-sm text-muted">A simulated tactical-camera feed of Barcelona v Real Madrid, rebuilt from real event data. See every analysis feature working instantly.</p>
        </button>
        <button onClick={() => loadSample()} className={`group rounded-2xl border bg-panel p-5 text-left transition hover:border-accent ${isSample ? "border-accent" : "border-line"}`}>
          <div className="text-xs font-semibold uppercase tracking-widest text-muted">▶ Real footage sample</div>
          <div className="font-display mt-2 font-semibold group-hover:text-accent">Ajax v FC Utrecht</div>
          <p className="mt-1 text-sm text-muted">Real Eredivisie fan footage. Watch the AI detect players on the pitch, split them by kit and track them.</p>
        </button>
        <label className="cursor-pointer rounded-2xl border border-dashed border-line bg-panel p-5 transition hover:border-accent"
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files?.[0]); }}>
          <div className="text-xs font-semibold uppercase tracking-widest text-muted">⬆ Upload a match video</div>
          <div className="font-display mt-2 font-semibold">Drop a file or click to browse</div>
          <p className="mt-1 text-sm text-muted">MP4, WebM or MOV. Everything runs on your device; the video is never uploaded anywhere.</p>
          <input type="file" accept="video/*" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        <div className="rounded-2xl border border-line bg-panel p-5">
          <div className="text-xs font-semibold uppercase tracking-widest text-muted">🔗 Link a video</div>
          <div className="mt-3 flex gap-2">
            <input value={urlInput} onChange={(e) => setUrlInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onUrl()} placeholder="https://…/match.mp4" className="min-w-0 flex-1 text-sm" aria-label="Video URL" />
            <button onClick={onUrl} className="rounded-lg bg-accent px-3 text-sm font-semibold text-bg">Load</button>
          </div>
          <p className="mt-2 text-xs text-muted">Direct video links only (.mp4/.webm). YouTube can&apos;t be analysed in a browser.</p>
        </div>
      </div>
      {error && <div className="rounded-xl border border-bad/40 bg-bad/10 p-3 text-sm">{error}</div>}

      {!src && !demo && (
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-line bg-panel p-6 md:grid-cols-4">
          {[
            ["1", "Detect", "A neural network (COCO-SSD) finds every player and the ball in each frame."],
            ["2", "Split teams", "Kit colours are clustered with k-means, so players are assigned to teams automatically."],
            ["3", "Track", "Players are tracked frame-to-frame and projected onto a 2D tactical board."],
            ["4", "Analyse", "Team shape, width, compactness, defensive line, formation and possession, all live."],
          ].map(([n, t, d]) => (
            <div key={n}>
              <div className="font-display text-3xl font-bold text-accent/40">{n}</div>
              <div className="font-display font-semibold">{t}</div>
              <p className="mt-1 text-sm text-muted">{d}</p>
            </div>
          ))}
        </div>
      )}

      {(src || demo) && (
        <>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.35fr_1fr]">
            <div className="min-w-0">
              <div className="relative overflow-hidden rounded-2xl border border-line bg-black">
                {demo ? (
                  <>
                    <canvas ref={demoCanvas} className="block aspect-video w-full" aria-label="Simulated tactical camera feed" />
                    {demoStatus && <div className="absolute inset-0 grid place-items-center text-sm text-muted">{demoStatus}</div>}
                    <button onClick={() => setDemoPlaying(!demoPlaying)} className="absolute bottom-3 left-3 grid h-10 w-10 place-items-center rounded-full bg-accent text-bg" aria-label={demoPlaying ? "Pause" : "Play"}>
                      {demoPlaying ? <svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="1" width="3.5" height="12" fill="currentColor" /><rect x="8.5" y="1" width="3.5" height="12" fill="currentColor" /></svg>
                        : <svg width="14" height="14" viewBox="0 0 14 14"><path d="M3 1l10 6-10 6z" fill="currentColor" /></svg>}
                    </button>
                  </>
                ) : (
                  <video ref={videoRef} src={src ?? undefined} crossOrigin="anonymous" controls muted playsInline onLoadedData={onLoaded} className="block aspect-video w-full" />
                )}
                <canvas ref={overlayRef} onClick={onOverlayClick}
                  className={`absolute inset-0 h-full w-full ${calib.active ? "cursor-crosshair" : "pointer-events-none"}`} style={{ height: "calc(100% - 0px)" }} />
                {!demo && <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-2 text-[11px]">
                  <span className="rounded-full bg-bg/80 px-2 py-0.5 backdrop-blur">
                    {modelState === "loading" ? `Downloading AI model (${modelBase === "mobilenet_v2" ? "67" : "18"} MB, first time only)…` : modelState === "error" ? "Model failed to load" : modelState === "ready" ? `AI ${analyzing ? "on" : "paused"} · ${live.fps.toFixed(1)} fps` : "AI idle"}
                  </span>
                  {modelState === "ready" && analyzing && <span className="rounded-full bg-bg/80 px-2 py-0.5 backdrop-blur">{live.onPitch} players on pitch</span>}
                  {modelState === "ready" && analyzing && !live.wide && <span className="rounded-full bg-[#fbbf24]/90 px-2 py-0.5 text-bg">Close-up / crowd shot: analysis paused</span>}
                </div>}
                {calib.active && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-14 mx-auto w-fit rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-bg">
                    Pause the video, then click the {CLICK_ORDER[calib.clicks.length]} point ({calib.clicks.length + 1}/4)
                  </div>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span className="truncate">{demo ? <>Simulated feed: ball path and possession from the real 2016 El Clásico (StatsBomb events); player positions modelled from each side&apos;s starting formation.</> : isSample ? <>Sample: {SAMPLE.title} · <a href={SAMPLE.page} target="_blank" rel="noreferrer" className="underline">{SAMPLE.credit}</a></> : srcLabel}</span>
                {isSample && (
                  <span className="flex gap-1">
                    {(["480p", "1080p"] as const).map((qq) => (
                      <button key={qq} onClick={() => { setQuality(qq); loadSample(qq); }} className={`rounded-md border px-2 py-0.5 ${quality === qq ? "border-accent text-text" : "border-line"}`}>{qq}{qq === "1080p" ? " (sharper detection)" : ""}</button>
                    ))}
                  </span>
                )}
              </div>

              {/* Controls */}
              <div className="mt-3 grid grid-cols-1 gap-3 rounded-2xl border border-line bg-panel p-4 md:grid-cols-2">
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-widest text-muted">Teams</div>
                  {[0, 1].map((k) => (
                    <div key={k} className="flex items-center gap-2">
                      <span className="h-6 w-6 flex-none rounded-md border-2" style={{ background: kit(k), borderColor: teamColor(k) }} title="Detected kit colour" />
                      <input value={names[k]} onChange={(e) => setNames(k ? [names[0], e.target.value] : [e.target.value, names[1]])} className="min-w-0 flex-1 !py-1 text-sm" aria-label={`Team ${k + 1} name`} />
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button onClick={() => { if (teamCenters.current) { const c = teamCenters.current; teamCenters.current = [c[1], c[0], c[2]]; } resetAnalysis(); }} className="rounded-md border border-line px-2 py-1 text-xs hover:border-accent">Swap colours</button>
                    <button onClick={() => setAttacksRight(!attacksRight)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-accent">{names[0]} attack {attacksRight ? "→" : "←"}</button>
                    <button onClick={() => setAnalyzing(!analyzing)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-accent">{analyzing ? "Pause AI" : "Resume AI"}</button>
                    <button onClick={() => setTiles(tiles === 1 ? 2 : 1)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-accent">{tiles === 2 ? "Detail: high (4 tiles)" : "Detail: fast"}</button>
                    <button onClick={() => { const nb = modelBase === "mobilenet_v2" ? "lite_mobilenet_v2" : "mobilenet_v2"; setModelBase(nb); model.current = null; loadModel(nb, true); }}
                      className="rounded-md border border-line px-2 py-1 text-xs hover:border-accent" disabled={modelState === "loading"}>{modelBase === "mobilenet_v2" ? "Model: accurate (67 MB)" : "Model: fast (18 MB)"}</button>
                  </div>
                </div>
                {demo ? (
                  <div className="space-y-2 text-sm text-muted">
                    <div className="text-[11px] font-semibold uppercase tracking-widest">Demo feed</div>
                    <p>This feed is already in pitch coordinates, so every metric is in real metres. With your own footage the AI detects players with a neural network first, then runs the same analysis.</p>
                  </div>
                ) : (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-widest text-muted">Pitch calibration (optional, gives real metres)</div>
                  <select value={calib.preset} onChange={(e) => setCalib({ preset: e.target.value, clicks: [], H: null, active: false })} className="w-full text-sm">
                    {Object.entries(PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
                  </select>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => { videoRef.current?.pause(); setCalib({ ...calib, clicks: [], H: null, active: true }); }} className="rounded-md bg-accent px-3 py-1 text-xs font-semibold text-bg">{calib.H ? "Re-calibrate" : "Calibrate"}</button>
                    {calib.H && <button onClick={() => { setCalib({ ...calib, clicks: [], H: null, active: false }); resetAnalysis(); }} className="rounded-md border border-line px-2 py-1 text-xs">Clear</button>}
                    <span className="self-center text-xs text-muted">{calib.H ? "✓ Calibrated" : "Uncalibrated: positions are relative to the camera view"}</span>
                  </div>
                  <p className="text-[11px] text-muted">Calibration holds while the camera doesn&apos;t move. Best with a fixed wide camera (tripod, drone, Veo-style). For panning broadcast or fan footage, use uncalibrated mode.</p>
                </div>
                )}
              </div>
            </div>

            {/* Tactical board */}
            <div className="min-w-0 space-y-4">
              <div className="rounded-2xl border border-line bg-panel p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-widest text-muted">Live tactical board {calib.H || demo ? "" : "(camera view)"}</span>
                  <button onClick={() => setShowHeat(!showHeat)} className={`rounded-md border px-2 py-0.5 text-[11px] ${showHeat ? "border-accent" : "border-line text-muted"}`}>Heatmap</button>
                </div>
                <Pitch>
                  {showHeat && (["A", "B"] as const).map((k, ki) => {
                    const g = heat.current[k]; const mx = Math.max(...g, 1);
                    return g.map((v, i) => v > 0 && <rect key={`${k}${i}`} x={(i % 12) * 10} y={Math.floor(i / 12) * 10} width={10} height={10} fill={ki ? "rgb(34,211,238)" : "rgb(198,244,50)"} opacity={(v / mx) * 0.5} />);
                  })}
                  {live.snapshot.map((tr) => (
                    <g key={tr.id}>
                      {tr.trail.length > 1 && <polyline points={tr.trail.map((p) => p.join(",")).join(" ")} fill="none" stroke={tr.team === 0 ? "var(--accent)" : tr.team === 1 ? "var(--accent2)" : "#94a3b8"} strokeOpacity={0.35} strokeWidth={0.5} />}
                      <circle cx={tr.x} cy={tr.y} r={1.8} fill={tr.team === 0 ? "var(--accent)" : tr.team === 1 ? "var(--accent2)" : "#94a3b8"} stroke="var(--bg)" strokeWidth={0.4} />
                    </g>
                  ))}
                  {live.ball && <circle cx={live.ball[0]} cy={live.ball[1]} r={1.1} fill="#fff" />}
                </Pitch>
                <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted">
                  <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-accent" />{names[0]}</span>
                  <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-accent2" />{names[1]}</span>
                  <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#94a3b8]" />Referee / unassigned</span>
                </div>
              </div>

              <div className="rounded-2xl border border-line bg-panel p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-widest text-muted">Team shape</span>
                  <span className="text-[11px] text-muted">{tl.length} samples</span>
                </div>
                {A && B ? (
                  <div className="space-y-2.5 text-sm">
                    {([
                      ["Width", toM(A.width, "y"), toM(B.width, "y"), units],
                      ["Depth (back to front)", toM(A.depth, "x"), toM(B.depth, "x"), units],
                      ["Players read per frame", A.n, B.n, ""],
                      ...(totalPoss ? [["Possession (ball proximity)", (possCount.current.A / totalPoss) * 100, (possCount.current.B / totalPoss) * 100, "%"]] : []),
                    ] as [string, number, number, string][]).map(([l, a, b, u]) => (
                      <div key={l}>
                        <div className="flex justify-between text-xs"><b style={{ color: "var(--accent)" }}>{a.toFixed(0)}{u === "%" ? "%" : ""}</b><span className="text-muted">{l}{u && u !== "%" ? ` (${u})` : ""}</span><b style={{ color: "var(--accent2)" }}>{b.toFixed(0)}{u === "%" ? "%" : ""}</b></div>
                        <div className="mt-1 flex h-1.5 overflow-hidden rounded-full"><div style={{ width: `${(a / (a + b || 1)) * 100}%`, background: "var(--accent)" }} /><div style={{ flex: 1, background: "var(--accent2)" }} /></div>
                      </div>
                    ))}
                    <div className="flex justify-between pt-1 text-xs">
                      <span>Shape: <b style={{ color: "var(--accent)" }}>{A.formation ?? "reading…"}</b></span>
                      <span>Shape: <b style={{ color: "var(--accent2)" }}>{B.formation ?? "reading…"}</b></span>
                    </div>
                    <ShapeChart tl={tl} />
                  </div>
                ) : <p className="text-sm text-muted">{modelState === "ready" ? "Gathering data. Metrics appear after a few seconds of wide-angle play." : "Waiting for the AI model…"}</p>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.35fr_1fr]">
            <div className="rounded-2xl border border-line bg-panel p-5">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-widest text-muted">What the AI sees</span>
                <button onClick={download} disabled={!tl.length} className="rounded-md border border-line px-2.5 py-1 text-xs hover:border-accent disabled:opacity-40">Download report (JSON)</button>
              </div>
              {insights.length ? (
                <ul className="space-y-2.5">
                  {insights.map((t, i) => <li key={i} className="flex gap-2.5 text-sm"><span className="mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-full bg-accent/15 text-[11px] font-bold text-accent">→</span>{t}</li>)}
                </ul>
              ) : <p className="text-sm text-muted">Insights build up as the video plays. Let it run through some open play.</p>}
            </div>
            <div className="rounded-2xl border border-line bg-panel p-5 text-sm text-muted">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-widest">How accurate is this?</div>
              <ul className="list-disc space-y-1.5 pl-4">
                <li>Detection runs a general-purpose model in your browser, so tiny or overlapping players can be missed. High-detail mode and 1080p help.</li>
                <li>Teams are split by kit colour. If the colours look swapped, press <b className="text-text">Swap colours</b>.</li>
                <li>Without calibration, distances are relative to the camera view. Calibrate a fixed camera to get metres.</li>
                <li>Close-ups, replays and crowd shots are detected and skipped automatically.</li>
              </ul>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ShapeChart({ tl }: { tl: Sample[] }) {
  const pts = tl.slice(-120);
  if (pts.length < 3) return null;
  const W = 300, H = 70;
  const vals = pts.flatMap((s) => [s.A?.width, s.B?.width]).filter((v): v is number => v != null);
  const mx = Math.max(...vals, 1);
  const line = (k: "A" | "B") => pts.map((s, i) => (s[k] ? `${(i / (pts.length - 1)) * W},${H - (s[k]!.width / mx) * (H - 6)}` : null)).filter(Boolean).join(" ");
  return (
    <div className="pt-2">
      <div className="text-[10px] uppercase tracking-widest text-muted">Width over time</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full">
        <polyline points={line("A")} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
        <polyline points={line("B")} fill="none" stroke="var(--accent2)" strokeWidth={1.5} />
      </svg>
    </div>
  );
}
