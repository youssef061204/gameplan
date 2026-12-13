"use client";
import { useEffect, useState } from "react";
import type { Summary } from "@/lib/types";
import { MatchReplay } from "./MatchReplay";
import { VideoLab } from "./VideoLab";

export function LiveLab({ s }: { s: Summary }) {
  const [mode, setMode] = useState<"replay" | "video" | null>(null);
  const [match, setMatch] = useState<number | undefined>(undefined);
  const [minute, setMinute] = useState<number | undefined>(undefined);
  const [auto, setAuto] = useState<"demo" | "real">("demo");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const m = Number(q.get("match"));
    if (m) setMatch(m);
    const t = Number(q.get("t"));
    if (t) setMinute(t);
    setAuto(q.get("sample") === "real" ? "real" : "demo");
    setMode(q.get("mode") === "video" ? "video" : "replay");
  }, []);
  const switchMode = (m: "replay" | "video") => {
    setMode(m);
    const url = new URL(window.location.href);
    if (m === "video") { url.searchParams.set("mode", "video"); url.searchParams.delete("match"); } else url.searchParams.delete("mode");
    window.history.replaceState(null, "", url.toString());
  };
  return (
    <div className="space-y-5">
      <a href="/livemode" className="flex items-center justify-between gap-3 rounded-2xl border border-bad/40 bg-bad/5 px-4 py-3 text-sm hover:border-bad">
        <span><b className="text-bad">Live Mode</b> <span className="text-muted">tracks a match as it happens: 3D digital twin, pitch control, forecasts and counterfactuals.</span></span>
        <span className="font-semibold text-text">Open →</span>
      </a>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {([
          ["replay", "Match Replay", "Link any of 1,551 games and replay it with live stats, xG race, momentum, commentary and AI style detection."],
          ["video", "Video Analysis", "Upload or link match footage. Computer vision detects, splits and tracks both teams and reads their shape."],
        ] as const).map(([k, t, d]) => (
          <button key={k} onClick={() => switchMode(k)}
            className={`rounded-2xl border p-4 text-left transition ${mode === k ? "border-accent bg-accent/5" : "border-line bg-panel hover:border-accent/50"}`}>
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${mode === k ? "animate-pulse bg-accent" : "bg-muted/40"}`} />
              <span className="font-display font-semibold">{t}</span>
            </div>
            <p className="mt-1 text-sm text-muted">{d}</p>
          </button>
        ))}
      </div>
      {mode === "replay" && <MatchReplay s={s} initialMatch={match} initialMinute={minute} />}
      {mode === "video" && <VideoLab auto={auto} />}
    </div>
  );
}
