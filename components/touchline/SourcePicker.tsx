"use client";
import { useState } from "react";

export type SourceChoice =
  | { kind: "sim"; game: number; startMin: number }
  | { kind: "screen" }
  | { kind: "camera" }
  | { kind: "url"; url: string }
  | { kind: "file"; file: File }
  | { kind: "sample" }
  | { kind: "ws"; url: string };

const GAMES = [
  { g: 2, label: "Sample Game 2", note: "held-out test match: no model was trained on it" },
  { g: 1, label: "Sample Game 1", note: "training match" },
  { g: 3, label: "Sample Game 3", note: "training match (EPTS format)" },
];

export function SourcePicker({ onPick, onClose }: { onPick: (s: SourceChoice) => void; onClose?: () => void }) {
  const [game, setGame] = useState(2);
  const [startMin, setStartMin] = useState(0);
  const [url, setUrl] = useState("");
  const [ws, setWs] = useState("ws://localhost:8765");
  const [err, setErr] = useState("");
  return (
    <div className="rounded-3xl border border-line bg-panel/95 p-5 backdrop-blur-xl sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Connect a source</p>
          <h2 className="font-display mt-1 text-2xl font-bold tracking-tight">What are we watching?</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">Every source feeds the same engine one frame at a time, so nothing downstream can see the future. Use only footage or feeds you are authorised to analyse.</p>
        </div>
        {onClose && <button onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-sm text-muted hover:text-text">Close</button>}
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        <section className="rounded-2xl border border-line bg-panel2 p-4">
          <Tag color="#c6f432">Simulated live</Tag>
          <h3 className="font-display mt-2 font-semibold">Replay real tracking as if live</h3>
          <p className="mt-1 text-sm text-muted">Metrica Sports optical tracking, released on a wall clock at 10 Hz. Positions come from the provider, not GamePlan&apos;s vision.</p>
          <div className="mt-3 space-y-1.5">
            {GAMES.map((x) => (
              <label key={x.g} className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm ${game === x.g ? "border-accent/70 bg-accent/5" : "border-line"}`}>
                <input type="radio" name="game" checked={game === x.g} onChange={() => setGame(x.g)} className="mt-1" />
                <span><span className="font-medium">{x.label}</span><span className="block text-xs text-muted">{x.note}</span></span>
              </label>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm text-muted">Join at minute
            <input type="number" min={0} max={95} value={startMin} onChange={(e) => setStartMin(Number(e.target.value))} className="w-20" />
          </label>
          <button onClick={() => onPick({ kind: "sim", game, startMin })} className="mt-3 w-full rounded-xl bg-accent px-4 py-2.5 font-semibold text-bg hover:brightness-110">Go live</button>
        </section>

        <section className="rounded-2xl border border-line bg-panel2 p-4">
          <Tag color="#fb7185">Live computer vision</Tag>
          <h3 className="font-display mt-2 font-semibold">Track a live video in your browser</h3>
          <p className="mt-1 text-sm text-muted">Detects and tracks players and the ball on-device, then reconstructs them on the pitch. Footage never leaves your machine.</p>
          <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
            <button onClick={() => onPick({ kind: "screen" })} className="rounded-xl border border-line px-3 py-2.5 text-left hover:border-accent"><b className="block">Share a tab</b><span className="text-xs text-muted">the broadcast you are watching</span></button>
            <button onClick={() => onPick({ kind: "camera" })} className="rounded-xl border border-line px-3 py-2.5 text-left hover:border-accent"><b className="block">Camera</b><span className="text-xs text-muted">webcam or capture card</span></button>
            <label className="cursor-pointer rounded-xl border border-line px-3 py-2.5 hover:border-accent"><b className="block">Video file</b><span className="text-xs text-muted">mp4 / webm / mov</span>
              <input type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick({ kind: "file", file: f }); }} />
            </label>
            <button onClick={() => onPick({ kind: "sample" })} className="rounded-xl border border-line px-3 py-2.5 text-left hover:border-accent"><b className="block">Sample clip</b><span className="text-xs text-muted">Ajax v Utrecht, CC BY 3.0</span></button>
          </div>
          <div className="mt-2 flex gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="HLS .m3u8 or .mp4 URL" className="min-w-0 flex-1 text-sm" />
            <button onClick={() => {
              const u = url.trim();
              if (!/^https?:\/\//.test(u)) { setErr("Enter an http(s) URL to an .m3u8 playlist or a video file."); return; }
              if (/youtube\.com|youtu\.be|twitch\.tv|vimeo\.com/.test(u)) { setErr("Those sites do not let a web page read video pixels. Open the stream in another tab and use “Share a tab”."); return; }
              setErr(""); onPick({ kind: "url", url: u });
            }} className="rounded-xl border border-line px-3 text-sm hover:border-accent">Open</button>
          </div>
          {err && <p className="mt-2 text-xs text-bad">{err}</p>}
        </section>

        <section className="rounded-2xl border border-line bg-panel2 p-4">
          <Tag color="#38bdf8">Live tracking feed</Tag>
          <h3 className="font-display mt-2 font-semibold">Connect a GPU server or provider</h3>
          <p className="mt-1 text-sm text-muted">Any process that streams <code className="text-text">touchline.gamestate/v1</code> frames over WebSocket. GamePlan ships one: YOLO + ByteTrack on your GPU, reading RTSP, HLS, a capture device or a file.</p>
          <pre className="mt-3 overflow-x-auto rounded-lg border border-line bg-bg p-2 text-[11px] leading-relaxed text-muted">{`pip install -r pipeline/touchline/requirements.txt
python pipeline/touchline/live_server.py \\
  --source rtsp://camera/stream --calib calib.json`}</pre>
          <div className="mt-3 flex gap-2">
            <input value={ws} onChange={(e) => setWs(e.target.value)} className="min-w-0 flex-1 text-sm" />
            <button onClick={() => onPick({ kind: "ws", url: ws.trim() })} className="rounded-xl bg-accent2 px-3 text-sm font-semibold text-bg">Connect</button>
          </div>
          <p className="mt-2 text-xs text-muted">Reconnects automatically with backoff; dropped and malformed frames are counted, never invented.</p>
        </section>
      </div>
    </div>
  );
}

function Tag({ color, children }: { color: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-widest" style={{ color }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{children}
    </span>
  );
}
