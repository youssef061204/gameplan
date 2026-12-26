"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LiveEngine } from "@/lib/touchline/engine";
import { MetricaReplayFeed, WebSocketFeed, type Feed, type FeedStatus, type MetricaMeta } from "@/lib/touchline/feeds";
import { Forecaster, passOptions, pitchControl, type PassModelJSON, type XT, type Forecast, type PassOption, type PCGrid } from "@/lib/touchline/models";
import type { MatchInfo, Provenance } from "@/lib/touchline/schema";
import { VisionFeed, CALIB_PRESETS } from "@/lib/touchline/visionFeed";
import { frameAtTime, fmtClock, label } from "@/lib/touchline/view";
import { homography } from "@/lib/vision";
import { Twin3D, type CameraMode, type TwinExtras, type TwinOverlays } from "./Twin3D";
import { SourcePicker, type SourceChoice } from "./SourcePicker";
import { TacticalLab, FuturesArena, PlayersPanel, AnalystPanel, Scorecard } from "./Panels";

const TABS = ["Match Centre", "Tactical Lab", "Futures Arena", "Players", "AI Analyst", "Scorecard"] as const;
type Tab = (typeof TABS)[number];
const SPEEDS = [1, 2, 4, 8, 16];
const SAMPLE_CLIP = "https://upload.wikimedia.org/wikipedia/commons/transcoded/3/3e/Ajax_v_Utrecht_Dec_2024_edited.webm/Ajax_v_Utrecht_Dec_2024_edited.webm.480p.vp9.webm";

export const PROV: Record<Provenance, { label: string; color: string; desc: string }> = {
  "simulated-live": { label: "SIMULATED LIVE", color: "#c6f432", desc: "Prerecorded provider tracking released frame by frame on a wall clock. No future frames are available to any model." },
  "live-cv": { label: "LIVE INFERENCE", color: "#fb7185", desc: "GamePlan computer vision running on a live video source in this browser." },
  "live-feed": { label: "LIVE FEED", color: "#38bdf8", desc: "Frames streamed from an external tracker over WebSocket." },
};

export type Models = { forecaster: Forecaster | null; pass: PassModelJSON | null; xt: XT | null };

export function LiveMode() {
  const engineRef = useRef<LiveEngine | null>(null);
  const feedRef = useRef<Feed | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [info, setInfo] = useState<MatchInfo | null>(null);
  const [meta, setMeta] = useState<MetricaMeta | null>(null);
  const [picker, setPicker] = useState(false);
  const [tab, setTab] = useState<Tab>("Match Centre");
  const [wideAnalysis, setWideAnalysis] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [camera, setCamera] = useState<CameraMode>("broadcast");
  const [overlays, setOverlays] = useState<TwinOverlays>({ control: false, trails: false, options: true, forecast: false, lines: true, labels: true });
  const [speed, setSpeedState] = useState(1);
  const [videoMode, setVideoMode] = useState<null | { label: string; seekable: boolean }>(null);
  const [calib, setCalib] = useState<{ active: boolean; preset: string; clicks: [number, number][]; done: boolean }>({ active: false, preset: "full", clicks: [], done: false });
  const [models, setModels] = useState<Models>({ forecaster: null, pass: null, xt: null });
  const extras = useRef<TwinExtras>({ pc: null, options: [], forecasts: [] });
  const [derived, setDerived] = useState<{ pc: PCGrid | null; options: PassOption[]; forecasts: Forecast[] }>({ pc: null, options: [], forecasts: [] });

  // playhead: live (follows the live edge) or dvr (fixed / playing through history)
  const play = useRef({ live: true, t: 0, playing: true, speed: 1 });
  const [, setPlayTick] = useState(0);
  const getT = useCallback(() => {
    const e = engineRef.current;
    if (!e || !e.length) return 0;
    if (videoMode && videoRef.current) return Math.min(e.liveT, videoRef.current.currentTime);
    if (play.current.live) return Math.max(0, e.liveT - 0.12);
    return Math.min(play.current.t, e.liveT);
  }, [videoMode]);

  // load trained models once
  useEffect(() => {
    Forecaster.load().then((f) => setModels((m) => ({ ...m, forecaster: f }))).catch(() => {});
    fetch("/data/touchline/pass_model.json").then((r) => r.json()).then((p) => setModels((m) => ({ ...m, pass: p }))).catch(() => {});
    fetch("/data/touchline/xt.json").then((r) => r.json()).then((x) => setModels((m) => ({ ...m, xt: x }))).catch(() => {});
  }, []);

  const stopAll = useCallback(() => {
    feedRef.current?.stop();
    feedRef.current = null;
    const v = videoRef.current;
    if (v) {
      const so = v.srcObject as MediaStream | null;
      so?.getTracks().forEach((t) => t.stop());
      v.srcObject = null;
      v.removeAttribute("src");
      v.load();
    }
  }, []);

  const startFeed = useCallback((feed: Feed) => {
    feedRef.current = feed;
    engineRef.current = null;
    setSelected(null);
    play.current = { live: true, t: 0, playing: true, speed: play.current.speed };
    feed.start(
      (f) => { engineRef.current?.ingest(f); },
      (i) => {
        engineRef.current = new LiveEngine(i, feed.kind);
        (window as unknown as { __touchline?: LiveEngine }).__touchline = engineRef.current; // inspection hook for tests
        setInfo(i);
      },
      (s) => setStatus({ ...s }),
    );
  }, []);

  const pick = useCallback(async (s: SourceChoice) => {
    stopAll();
    setPicker(false);
    setVideoMode(null);
    setMeta(null);
    setCalib({ active: false, preset: "full", clicks: [], done: false });
    if (s.kind === "sim") {
      const feed = new MetricaReplayFeed(s.game, s.startMin * 60);
      feed.setSpeed(play.current.speed);
      startFeed(feed);
      const iv = setInterval(() => { if (feed.metaData) { setMeta(feed.metaData); clearInterval(iv); } }, 100);
      return;
    }
    if (s.kind === "ws") { startFeed(new WebSocketFeed(s.url)); return; }
    const v = videoRef.current!;
    v.muted = true;
    let labelText = "";
    let seekable = false;
    try {
      if (s.kind === "screen") {
        v.srcObject = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false });
        labelText = "Shared tab / screen";
      } else if (s.kind === "camera") {
        v.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
        labelText = "Camera / capture device";
      } else if (s.kind === "file") {
        v.crossOrigin = "anonymous";
        v.src = URL.createObjectURL(s.file);
        labelText = s.file.name; seekable = true;
      } else if (s.kind === "sample") {
        v.crossOrigin = "anonymous";
        v.src = SAMPLE_CLIP;
        labelText = "Ajax v FC Utrecht (FCUFAN, Wikimedia Commons, CC BY 3.0)"; seekable = true;
        v.addEventListener("loadedmetadata", () => { v.currentTime = 400; }, { once: true });
      } else if (s.kind === "url") {
        v.crossOrigin = "anonymous";
        labelText = s.url.split("/").pop() ?? s.url;
        if (/\.m3u8(\?|$)/.test(s.url) && !v.canPlayType("application/vnd.apple.mpegurl")) {
          const Hls = (await import("hls.js")).default;
          if (!Hls.isSupported()) throw new Error("HLS is not supported in this browser");
          const hls = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 2 });
          hls.loadSource(s.url);
          hls.attachMedia(v);
          hls.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) setStatus((st) => ({ ...(st ?? { received: 0, dropped: 0, gaps: 0, latencyMs: null, fps: 0 }), state: "error", message: `stream error: ${d.details}` })); });
        } else { v.src = s.url; seekable = true; }
      }
      await v.play().catch(() => {});
    } catch (e) {
      setStatus({ state: "error", message: String((e as Error).message ?? e), received: 0, dropped: 0, gaps: 0, latencyMs: null, fps: 0 });
      return;
    }
    setVideoMode({ label: labelText, seekable });
    const feed = new VisionFeed(v, labelText);
    startFeed(feed);
  }, [startFeed, stopAll]);

  // first visit: start simulated live straight away (deep links: ?game=1&t=600)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const game = Number(q.get("game") ?? 2);
    const t = Number(q.get("t") ?? 0);
    pick({ kind: "sim", game: [1, 2, 3].includes(game) ? game : 2, startMin: Math.max(0, t / 60) });
    return () => stopAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // derived analytics for overlays, computed on the 125 ms UI clock (never from render effects)
  const needPC = overlays.control || tab === "Tactical Lab";
  const needFC = overlays.forecast || tab === "Futures Arena";
  const deriveCtx = useRef({ needPC, needFC, selected, models, lastI: -1, lastKey: "" });
  deriveCtx.current = { ...deriveCtx.current, needPC, needFC, selected, models };
  const derive = useCallback(() => {
    const engine = engineRef.current;
    const c = deriveCtx.current;
    if (!engine || !engine.length) return;
    const f = frameAtTime(engine, getT());
    if (!f) return;
    const key = `${c.needPC}|${c.needFC}|${c.selected}|${!!c.models.forecaster}|${!!c.models.pass}`;
    if (f.i === c.lastI && key === c.lastKey) return;
    c.lastI = f.i; c.lastKey = key;
    const pc = c.needPC ? pitchControl(f, engine.info) : null;
    let options: PassOption[] = [];
    const m = c.models;
    if (m.pass && m.xt && f.possession.team && f.possession.playerId) options = passOptions(f, engine.info, m.pass, m.xt, engine.attackDir(f.possession.team, f.period));
    let forecasts: Forecast[] = [];
    if (c.needFC && m.forecaster) {
      const fm = m.forecaster.meta;
      const samples = Array.from({ length: fm.H }, (_, k) => { const mm = engine.positionsNear(f.t - (fm.H - 1 - k) * fm.dt); const out = new Map(mm); if (mm.ball) out.set("__ball", mm.ball); return out; });
      const teams = new Map(f.agents.filter((a) => a.team === "home" || a.team === "away").map((a) => [a.id, a.team as "home" | "away"]));
      forecasts = m.forecaster.predict(samples, teams, (tm) => engine.attackDir(tm, f.period), c.selected ? [c.selected, "__ball"] : undefined);
    }
    extras.current = { ...extras.current, pc, options, forecasts };
    setDerived({ pc, options, forecasts });
  }, [getT]);

  // UI clock: re-render panels ~8x per second; advance the DVR playhead
  useEffect(() => {
    let last = performance.now();
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const p = play.current;
      const e = engineRef.current;
      if (e && !p.live && p.playing && !videoMode) {
        p.t += dt * p.speed;
        if (p.t >= e.liveT - 0.15) { p.live = true; }
      }
    };
    loop();
    const iv = setInterval(() => { derive(); setVersion((v) => v + 1); setPlayTick((x) => x + 1); }, 125);
    return () => { cancelAnimationFrame(raf); clearInterval(iv); };
  }, [videoMode, derive]);



  const engine = engineRef.current;
  const t = getT();
  const frame = useMemo(() => (engine ? frameAtTime(engine, t) : null), [engine, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const seek = useCallback((time: number) => {
    const e = engineRef.current;
    if (!e) return;
    if (videoMode && videoRef.current && videoMode.seekable) { videoRef.current.currentTime = Math.max(0, time); return; }
    if (time >= e.liveT - 0.2) { play.current.live = true; return; }
    play.current = { ...play.current, live: false, t: Math.max(e.timeAt(0), time) };
  }, [videoMode]);
  const togglePause = () => {
    const e = engineRef.current;
    if (videoMode && videoRef.current) { const v = videoRef.current; if (v.paused) v.play(); else v.pause(); return; }
    if (!e) return;
    if (play.current.live) play.current = { ...play.current, live: false, t: e.liveT - 0.12, playing: false };
    else play.current.playing = !play.current.playing;
  };
  const setSpeed = (s: number) => {
    setSpeedState(s);
    play.current.speed = s;
    feedRef.current?.setSpeed?.(s);
    if (videoRef.current && videoMode?.seekable) videoRef.current.playbackRate = Math.min(4, s);
  };
  const goLive = () => { play.current = { ...play.current, live: true, playing: true }; if (videoMode && videoRef.current && videoMode.seekable && engine) videoRef.current.currentTime = engine.liveT; };

  // video overlay: detection boxes + calibration clicks
  useEffect(() => {
    const c = overlayRef.current, feed = feedRef.current;
    if (!c || !videoMode || !(feed instanceof VisionFeed)) return;
    const v = videoRef.current!;
    const ov = feed.overlay;
    c.width = v.videoWidth || 1280; c.height = v.videoHeight || 720;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    if (ov) {
      const sx = c.width / ov.W, sy = c.height / ov.H;
      for (const b of ov.boxes) {
        g.strokeStyle = b.team === 0 ? info?.teams.home.color ?? "#f43f5e" : b.team === 1 ? info?.teams.away.color ?? "#38bdf8" : "#e5e7eb";
        g.lineWidth = 2;
        g.strokeRect(b.x * sx, b.y * sy, b.w * sx, b.h * sy);
        if (b.track) { g.fillStyle = "rgba(6,8,12,0.7)"; g.fillRect(b.x * sx, b.y * sy - 16, 34, 15); g.fillStyle = "#fff"; g.font = "11px ui-sans-serif"; g.fillText(`T${b.track}`, b.x * sx + 3, b.y * sy - 5); }
      }
      if (ov.ball) { g.strokeStyle = "#c6f432"; g.lineWidth = 3; g.beginPath(); g.arc((ov.ball.x + ov.ball.w / 2) * sx, (ov.ball.y + ov.ball.h / 2) * sy, Math.max(8, ov.ball.w * sx), 0, Math.PI * 2); g.stroke(); }
      if (!ov.wide) { g.fillStyle = "rgba(6,8,12,0.6)"; g.fillRect(0, 0, c.width, 34); g.fillStyle = "#fbbf24"; g.font = "16px ui-sans-serif"; g.fillText("Close-up / replay detected: no pitch geometry, tracking paused", 12, 23); }
    }
    calib.clicks.forEach(([x, y], k) => { g.fillStyle = "#c6f432"; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill(); g.fillStyle = "#06080c"; g.font = "bold 11px ui-sans-serif"; g.fillText(String(k + 1), x - 3, y + 4); });
  });

  const onVideoClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!calib.active) return;
    const c = overlayRef.current!;
    const r = c.getBoundingClientRect();
    const p: [number, number] = [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height];
    const clicks = [...calib.clicks, p];
    if (clicks.length === 4) {
      const H = homography(clicks, CALIB_PRESETS[calib.preset].pts);
      const feed = feedRef.current;
      if (H && feed instanceof VisionFeed) feed.H = H;
      setCalib({ ...calib, clicks, active: false, done: !!H });
    } else setCalib({ ...calib, clicks });
  };

  const prov = engine ? PROV[engine.provenance] : null;
  const shapes = engine && frame ? engine.shapes(frame) : null;
  const evs = engine ? engine.eventsUntil(t).filter((x) => x.kind !== "possession-change" && x.kind !== "pass") : [];
  const formation = engine?.formations.filter((f) => f.t <= t).pop();
  const lag = engine ? Math.max(0, engine.liveT - t) : 0;
  const ann = meta?.events ?? null;

  return (
    <div className="space-y-4">
      {/* broadcast bar */}
      <div className="relative overflow-hidden rounded-2xl border border-line bg-panel">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full" style={{ background: prov?.color ?? "#8a99ab" }} />
            </span>
            <span className="font-display text-sm font-bold tracking-widest" style={{ color: prov?.color }} title={prov?.desc}>{prov?.label ?? "NO SOURCE"}</span>
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{info?.title ?? "Connecting…"}</div>
            <div className="text-[11px] text-muted">{status?.state === "live" ? `${status.fps.toFixed(0)} frames/s` : status?.state ?? "idle"}{status?.message ? ` · ${status.message}` : ""}{status && status.dropped ? ` · ${status.dropped} dropped` : ""}{status?.latencyMs != null && engine?.provenance !== "simulated-live" ? ` · ${status.latencyMs.toFixed(0)} ms latency` : ""}</div>
          </div>
          <div className="ml-auto flex items-center gap-4">
            {frame && info && (
              <div className="hidden items-center gap-2 sm:flex">
                <span className="text-xs font-semibold" style={{ color: info.teams.home.color }}>{info.teams.home.name}</span>
                <div className="h-2 w-32 overflow-hidden rounded-full bg-panel2">
                  <div className="h-full transition-all duration-500" style={{ width: `${possShare(engine!, t) * 100}%`, background: info.teams.home.color }} />
                </div>
                <span className="text-xs font-semibold" style={{ color: info.teams.away.color }}>{info.teams.away.name}</span>
              </div>
            )}
            <div className="font-display text-2xl font-bold tabular-nums">{fmtClock(t)}</div>
            <button onClick={() => setPicker(true)} className="rounded-xl border border-line px-3 py-1.5 text-sm hover:border-accent">Source</button>
          </div>
        </div>
        <div className="flex gap-1 overflow-x-auto border-t border-line px-2">
          {TABS.map((x) => (
            <button key={x} onClick={() => setTab(x)} aria-pressed={tab === x} aria-controls="live-analysis-panel" className={`relative whitespace-nowrap px-3 py-2.5 text-sm transition ${tab === x ? "text-text" : "text-muted hover:text-text"}`}>
              {x}
              {tab === x && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />}
            </button>
          ))}
        </div>
      </div>

      {picker && <SourcePicker onPick={pick} onClose={() => setPicker(false)} />}

      {/* video (live CV sources) — kept mounted so the stream keeps playing across tabs */}
      <div className={videoMode && tab === "Match Centre" ? "grid gap-4 lg:grid-cols-2" : "hidden"}>
        <div className="relative overflow-hidden rounded-2xl border border-line bg-black">
          <video ref={videoRef} className="block aspect-video w-full" playsInline muted controls={!!videoMode?.seekable} />
          <canvas ref={overlayRef} onClick={onVideoClick} className={`absolute inset-0 h-full w-full ${calib.active ? "cursor-crosshair" : "pointer-events-none"}`} />
          <div className="absolute left-3 top-3 rounded-lg bg-bg/80 px-2 py-1 text-[11px] text-muted backdrop-blur">{videoMode?.label}</div>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-4 text-sm">
          <h3 className="font-display font-semibold">Pitch calibration</h3>
          <p className="mt-1 text-muted">{calib.done ? "Calibrated: positions are in metres on a 105 x 68 m pitch. Recalibrate if the camera moves." : "Uncalibrated: the frame is stretched over the pitch, so positions and every metric are approximate. Click 4 known pitch points to calibrate a static camera."}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <select value={calib.preset} onChange={(e) => setCalib({ ...calib, preset: e.target.value })} className="text-sm">
              {Object.entries(CALIB_PRESETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <button onClick={() => setCalib({ ...calib, active: true, clicks: [] })} className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-bg">{calib.active ? `Click point ${calib.clicks.length + 1} of 4 (top-left, top-right, bottom-right, bottom-left)` : "Calibrate"}</button>
            {calib.done && <button onClick={() => { const f = feedRef.current; if (f instanceof VisionFeed) f.H = null; setCalib({ ...calib, done: false, clicks: [] }); }} className="rounded-lg border border-line px-3 py-1.5">Reset</button>}
          </div>
          <ul className="mt-4 space-y-1 text-xs text-muted">
            <li>• Detector: COCO-SSD (generic, not football-trained); 2x2 tiles help with distant players.</li>
            <li>• Track IDs are anonymous (T12). Identities are never guessed; kit colours split the teams.</li>
            <li>• Faded avatars are predicted through short occlusions, not measured.</li>
            <li>• Ball height is not estimated from a single camera.</li>
          </ul>
        </div>
      </div>

      <div className={`live-workspace ${tab !== "Match Centre" && wideAnalysis ? "live-workspace--wide" : ""}`}>
          <div className="space-y-3">
            <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-line bg-bg sm:aspect-[16/9]" data-testid="live-pitch">
              <Twin3D engine={engine} version={version} getT={getT} selected={selected} onSelect={setSelected} overlays={overlays} camera={camera} extras={extras} />
              <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-2 p-3">
                <div className="pointer-events-auto flex flex-wrap gap-1 rounded-xl bg-bg/70 p-1 backdrop-blur">
                  {(["broadcast", "tactical", "free", "sideline", "goal", "follow", "pov"] as CameraMode[]).map((m) => (
                    <button key={m} disabled={(m === "follow" || m === "pov") && !selected} onClick={() => setCamera(m)}
                      className={`rounded-lg px-2 py-1 text-[11px] capitalize transition disabled:opacity-30 ${camera === m ? "bg-accent text-bg" : "text-muted hover:text-text"}`}
                      title={m === "pov" ? "Estimated player view: eye height and heading are inferred from movement, not measured" : undefined}>
                      {m === "goal" ? "behind goal" : m === "pov" ? "player view" : m}
                    </button>
                  ))}
                </div>
                <div className="pointer-events-auto hidden flex-wrap gap-1 rounded-xl bg-bg/70 p-1 backdrop-blur sm:flex">
                  {(Object.keys(overlays) as (keyof TwinOverlays)[]).map((k) => (
                    <button key={k} onClick={() => setOverlays({ ...overlays, [k]: !overlays[k] })} className={`rounded-lg px-2 py-1 text-[11px] capitalize ${overlays[k] ? "bg-panel2 text-text" : "text-muted hover:text-text"}`}>
                      {k === "control" ? "pitch control" : k === "options" ? "pass options" : k}
                    </button>
                  ))}
                </div>
              </div>
              {!engine?.length && <div className="absolute inset-0 grid place-items-center text-sm text-muted">Waiting for the first frames…</div>}
              {selected && engine && frame && <SelectedCard engine={engine} id={selected} frame={frame} onClose={() => setSelected(null)} />}
              <div className="pointer-events-none absolute bottom-3 left-3 hidden rounded-lg bg-bg/70 px-2 py-1 text-[10px] text-muted backdrop-blur sm:block">Reconstruction from tracking data · ball height not modelled · click a player</div>
            </div>
            <Timeline engine={engine} t={t} onSeek={seek} ann={ann} />
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={togglePause} className="rounded-xl bg-panel2 px-4 py-2 text-sm font-semibold">{(videoMode ? videoRef.current?.paused : (!play.current.live && !play.current.playing)) ? "▶ Play" : "❚❚ Pause"}</button>
              <button onClick={() => seek(t - 10)} className="rounded-xl border border-line px-3 py-2 text-sm">−10 s</button>
              <button onClick={() => seek(t + 10)} disabled={lag < 1} className="rounded-xl border border-line px-3 py-2 text-sm disabled:opacity-30">+10 s</button>
              <div className="flex rounded-xl border border-line p-0.5">
                {SPEEDS.map((s) => <button key={s} onClick={() => setSpeed(s)} className={`rounded-lg px-2.5 py-1.5 text-xs ${speed === s ? "bg-accent text-bg" : "text-muted"}`}>{s}×</button>)}
              </div>
              <button onClick={goLive} className={`ml-auto flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-semibold ${lag < 1 ? "bg-bad/15 text-bad" : "border border-line text-muted hover:text-text"}`}>
                <span className={`h-2 w-2 rounded-full ${lag < 1 ? "animate-pulse bg-bad" : "bg-muted"}`} />{lag < 1 ? "LIVE" : `${fmtClock(lag)} behind · go live`}
              </button>
            </div>
          </div>

          <aside id="live-analysis-panel" aria-label={tab === "Match Centre" ? "Match information" : tab} className="live-analysis space-y-3">
            {tab === "Match Centre" ? <>
            <div className="rounded-2xl border border-line bg-panel p-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-widest text-muted">Live numbers</h3>
              {engine && info ? (
                <div className="mt-3 space-y-2 text-sm">
                  <StatRow label="Possession" h={`${Math.round(possShare(engine, t) * 100)}%`} a={`${Math.round((1 - possShare(engine, t)) * 100)}%`} info={info} />
                  <StatRow label="Passes (detected)" h={count(engine, t, "pass", "home")} a={count(engine, t, "pass", "away")} info={info} />
                  <StatRow label="Shots (detected)" h={count(engine, t, "shot", "home")} a={count(engine, t, "shot", "away")} info={info} />
                  <StatRow label="Pressing sequences" h={count(engine, t, "press", "home")} a={count(engine, t, "press", "away")} info={info} />
                  <StatRow label="Formation (30 s)" h={formation?.home ?? "–"} a={formation?.away ?? "–"} info={info} />
                  <StatRow label="Last line (m from goal)" h={shapes?.home?.lineHeight?.toFixed(0) ?? "–"} a={shapes?.away?.lineHeight?.toFixed(0) ?? "–"} info={info} />
                  <StatRow label="Width × depth (m)" h={shapes?.home ? `${shapes.home.width.toFixed(0)}×${shapes.home.depth.toFixed(0)}` : "–"} a={shapes?.away ? `${shapes.away.width.toFixed(0)}×${shapes.away.depth.toFixed(0)}` : "–"} info={info} />
                  <StatRow label="Distance (km)" h={teamDist(engine, "home")} a={teamDist(engine, "away")} info={info} />
                </div>
              ) : <p className="mt-2 text-sm text-muted">No data yet.</p>}
            </div>
            {frame?.possession.playerId && derived.options.length > 0 && engine && (
              <div className="rounded-2xl border border-line bg-panel p-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-widest text-muted">On the ball: {label(engine, frame.possession.playerId)}</h3>
                <div className="mt-2 space-y-1">
                  {derived.options.slice(0, 4).map((o) => (
                    <div key={o.to} className="flex items-center justify-between gap-2 text-xs">
                      <span>→ {label(engine, o.to)}</span>
                      <span className="flex items-center gap-2"><Bar v={o.p} /><span className="w-9 text-right tabular-nums">{o.offside ? "off" : `${Math.round(o.p * 100)}%`}</span></span>
                    </div>
                  ))}
                </div>
                <p className="mt-2 text-[10px] text-muted">Completion from the trained pass model, ranked by xT-weighted value.</p>
              </div>
            )}
            <div className="rounded-2xl border border-line bg-panel p-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-widest text-muted">Detected events</h3>
              <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto pr-1 text-xs">
                {evs.slice(-40).reverse().map((ev) => (
                  <li key={ev.id}>
                    <button onClick={() => seek(ev.t - 3)} className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-panel2">
                      <span className="w-10 shrink-0 tabular-nums text-muted">{fmtClock(ev.t)}</span>
                      <span className="h-2 w-2 shrink-0 translate-y-1 rounded-full" style={{ background: info?.teams[ev.team].color }} />
                      <span><b className="capitalize">{ev.kind.replace("-", " ")}</b>{ev.from && engine ? ` · ${label(engine, ev.from)}` : ""}{ev.note ? <span className="block text-muted">{ev.note}</span> : null}</span>
                    </button>
                  </li>
                ))}
                {!evs.length && <li className="text-muted">Nothing yet.</li>}
              </ul>
            </div>
            </> : <>
              <div className="live-analysis__header">
                <h2>{tab}</h2>
                <button type="button" className="live-analysis__resize" aria-pressed={wideAnalysis} onClick={() => setWideAnalysis((wide) => !wide)}>
                  {wideAnalysis ? "Narrow panel" : "Widen panel"}
                </button>
                <button type="button" onClick={() => setTab("Match Centre")}>Close</button>
              </div>
              <div className="live-analysis__body">
      {engine && frame && tab === "Tactical Lab" && <TacticalLab engine={engine} frame={frame} pc={derived.pc} options={derived.options} selected={selected} onSelect={setSelected} />}
      {engine && frame && tab === "Futures Arena" && <FuturesArena engine={engine} frame={frame} models={models} forecasts={derived.forecasts} selected={selected} onSelect={setSelected} live={play.current.live && !videoMode} onFreeze={() => { if (play.current.live) togglePause(); }} />}
      {engine && frame && tab === "Players" && <PlayersPanel engine={engine} frame={frame} selected={selected} onSelect={setSelected} />}
      {engine && tab === "AI Analyst" && <AnalystPanel engine={engine} now={t} models={models} annotations={ann} onSeek={seek} onSelect={setSelected} />}
      {tab === "Scorecard" && <Scorecard />}
      {!engine && tab !== "Scorecard" && <p className="text-sm text-muted">Waiting for the source…</p>}
              </div>
            </>}
          </aside>
      </div>
    </div>
  );
}

function possShare(e: LiveEngine, t: number) {
  let h = 0, n = 0;
  for (const p of e.timeline) { if (p.t > t) break; if (p.poss) { n++; if (p.poss === "home") h++; } }
  return n ? h / n : 0.5;
}
const count = (e: LiveEngine, t: number, kind: string, team: "home" | "away") => e.events.filter((x) => x.kind === kind && x.team === team && x.t <= t).length;
const teamDist = (e: LiveEngine, team: "home" | "away") => ([...e.stats.values()].filter((p) => p.team === team).reduce((s, p) => s + p.distance, 0) / 1000).toFixed(1);

function StatRow({ label: l, h, a, info }: { label: string; h: React.ReactNode; a: React.ReactNode; info: MatchInfo }) {
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
      <span className="font-semibold tabular-nums" style={{ color: info.teams.home.color }}>{h}</span>
      <span className="text-center text-[11px] text-muted">{l}</span>
      <span className="text-right font-semibold tabular-nums" style={{ color: info.teams.away.color }}>{a}</span>
    </div>
  );
}

function Bar({ v }: { v: number }) {
  return <span className="block h-1.5 w-20 overflow-hidden rounded-full bg-panel2"><span className="block h-full rounded-full" style={{ width: `${v * 100}%`, background: `hsl(${v * 120},85%,55%)` }} /></span>;
}

function SelectedCard({ engine, id, frame, onClose }: { engine: LiveEngine; id: string; frame: NonNullable<ReturnType<typeof frameAtTime>>; onClose: () => void }) {
  const a = frame.agents.find((x) => x.id === id);
  const st = engine.stats.get(id);
  if (!a || !st) return null;
  const col = a.team === "home" || a.team === "away" ? engine.info.teams[a.team].color : "#9ca3af";
  return (
    <div className="absolute bottom-10 right-3 w-60 rounded-2xl border border-line bg-bg/85 p-3 text-xs backdrop-blur-xl">
      <div className="flex items-center justify-between">
        <span className="font-display text-base font-bold" style={{ color: col }}>{label(engine, id)} <span className="text-xs font-normal text-muted">{id}</span></span>
        <button onClick={onClose} className="text-muted hover:text-text">✕</button>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
        <span className="text-muted">Speed</span><span>{(a.speed * 3.6).toFixed(1)} km/h</span>
        <span className="text-muted">Distance</span><span>{(st.distance / 1000).toFixed(2)} km</span>
        <span className="text-muted">Sprints</span><span>{st.sprints}</span>
        <span className="text-muted">Top speed</span><span>{(st.topSpeed * 3.6).toFixed(1)} km/h</span>
        <span className="text-muted">Passes</span><span>{st.passesDone}/{st.passes}</span>
        <span className="text-muted">Confidence</span><span>{((a.conf ?? 1) * 100).toFixed(0)}%{a.measured === false ? " (predicted)" : ""}</span>
      </div>
    </div>
  );
}

function Timeline({ engine, t, onSeek, ann }: { engine: LiveEngine | null; t: number; onSeek: (t: number) => void; ann: MetricaMeta["events"] | null }) {
  const ref = useRef<HTMLDivElement>(null);
  if (!engine || !engine.length) return <div className="h-16 rounded-xl border border-line bg-panel" />;
  const t0 = engine.timeAt(0), t1 = Math.max(engine.liveT, t0 + 60);
  const span = Math.max(1, t1 - t0);
  const X = (x: number) => `${((x - t0) / span) * 100}%`;
  const tl = engine.timeline;
  const step = Math.max(1, Math.floor(tl.length / 240));
  const shots = engine.events.filter((e) => e.kind === "shot");
  const goals = (ann ?? []).filter((e) => e.type === "SHOT" && e.sub.includes("GOAL") && e.t <= engine.liveT && e.t >= t0);
  return (
    <div ref={ref} className="relative h-16 cursor-pointer select-none overflow-hidden rounded-xl border border-line bg-panel focus-visible:ring-2 focus-visible:ring-accent"
      role="slider" tabIndex={0} aria-label="Replay position" aria-valuemin={Math.floor(t0)} aria-valuemax={Math.floor(engine.liveT)} aria-valuenow={Math.floor(t)} aria-valuetext={fmtClock(t)}
      onKeyDown={(event) => {
        const steps: Record<string, number | undefined> = { ArrowLeft: t - 5, ArrowRight: t + 5, Home: t0, End: engine.liveT };
        const target = steps[event.key];
        if (target === undefined) return;
        event.preventDefault();
        onSeek(target);
      }}
      onClick={(e) => { const r = ref.current!.getBoundingClientRect(); onSeek(t0 + ((e.clientX - r.left) / r.width) * span); }}>
      <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 1000 64">
        {tl.filter((_, k) => k % step === 0).map((p, k) => (
          <rect key={k} x={((p.t - t0) / span) * 1000} y={p.poss === "home" ? 32 - Math.abs(p.pHome - 0.5) * 50 : 32} width={(1000 * step) / Math.max(1, span)} height={Math.abs(p.pHome - 0.5) * 50} fill={p.poss === "home" ? engine.info.teams.home.color : p.poss === "away" ? engine.info.teams.away.color : "transparent"} opacity={0.5} />
        ))}
        <line x1={0} x2={1000} y1={32} y2={32} stroke="var(--line)" />
      </svg>
      {shots.map((s) => <span key={s.id} title={`${fmtClock(s.t)} shot (detected)`} className="absolute top-1 h-2 w-0.5" style={{ left: X(s.t), background: engine.info.teams[s.team].color }} />)}
      {goals.map((g, k) => <span key={k} title={`${fmtClock(g.t)} goal (provider annotation)`} className="absolute top-0.5 -translate-x-1/2 text-[10px]" style={{ left: X(g.t) }}>⚽</span>)}
      <div className="absolute inset-y-0 w-0.5 bg-white" style={{ left: X(t) }} />
      <div className="absolute bottom-1 left-2 text-[10px] text-muted">{fmtClock(t0)}</div>
      <div className="absolute bottom-1 right-2 text-[10px] text-bad">live {fmtClock(engine.liveT)}</div>
    </div>
  );
}
