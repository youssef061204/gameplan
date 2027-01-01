"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pitch, AttackArrow } from "@/components/Pitch";
import {
  backwards, guessHalves, PITCH, prepare, readTrack, teamPace, teamReport, toCsv, ZONES,
  type Fix, type PlayerReport, type PlayerTrack, type Shift, type Window,
} from "@/lib/watch/report";

type Loaded = { tracks: PlayerTrack[]; example: boolean };
type Example = { start: number; halves: Window[]; files: { name: string; t: number[]; lat: number[]; lon: number[] }[] };
type Column = "name" | "minutes" | "distance" | "perMinute" | "highSpeed" | "sprints" | "topSpeed" | "fade";

const COLUMNS: { key: Column; label: string; hint?: string }[] = [
  { key: "name", label: "Player" },
  { key: "minutes", label: "Minutes" },
  { key: "distance", label: "Distance", hint: "km" },
  { key: "perMinute", label: "Work rate", hint: "m/min" },
  { key: "highSpeed", label: "High speed", hint: "m over 19.8 km/h" },
  { key: "sprints", label: "Sprints", hint: "over 25.2 km/h" },
  { key: "topSpeed", label: "Top speed", hint: "km/h, rough" },
  { key: "fade", label: "2nd half", hint: "change in work rate" },
];
const NOISY = 0.7; // metres of jitter, between the good and poor signal the report was tested with
const BLOCK = 5 * 60;

const unpack = (d: number[], scale = 1) => {
  let sum = 0;
  return d.map((v) => (sum += v) / scale);
};
const clock = (t: number) => {
  const d = new Date(t * 1000);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, "0")).join(":");
};
/** The moment nearest `near` when the clock shows `value`. */
const moment = (value: string, near: number) => {
  const [h, m, s = 0] = value.split(":").map(Number);
  const d = new Date(near * 1000);
  d.setHours(h, m, s, 0);
  const t = d.getTime() / 1000;
  return [t - 86400, t, t + 86400].sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0];
};
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}%`;
const initials = (name: string) => (/\d+/.exec(name)?.[0] ?? name.split(/\s+/).map((w) => w[0]).join("")).slice(0, 3).toUpperCase();

export function WatchReport() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [halves, setHalves] = useState<Window[]>([]);
  const [flip, setFlip] = useState(false);
  const [shifts, setShifts] = useState<Record<string, Shift>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: Column; up: boolean }>({ key: "distance", up: false });
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  // False until the page can respond, so an early click is never lost.
  const ready = useSyncExternalStore(() => () => {}, () => true, () => false);
  const picker = useRef<HTMLInputElement>(null);

  const open = (players: { name: string; fixes: Fix[] }[], example: boolean, known?: Window[]) => {
    const tracks = prepare(players).filter((t) => t.parts.length);
    if (!tracks.length) throw new Error("None of these files has enough positions.");
    const times = known ?? guessHalves(tracks);
    setLoaded({ tracks, example });
    setHalves(times);
    setShifts({});
    setChosen(null);
    setFlip(backwards(teamReport(tracks, times).players));
  };

  const read = async (list: Iterable<File>) => {
    setBusy(true);
    const players: { name: string; fixes: Fix[] }[] = [];
    const wrong: string[] = [];
    for (const file of list) {
      try {
        if (/\.fit$/i.test(file.name)) throw new Error("is a FIT file. Export it as GPX or TCX instead.");
        const base = file.name.replace(/\.[^.]+$/, "").replace(/_/g, " ").trim() || "Player";
        const same = players.filter((p) => p.name === base || p.name.startsWith(`${base} (`)).length;
        players.push({ name: same ? `${base} (${same + 1})` : base, fixes: readTrack(await file.text()) });
      } catch (e) {
        wrong.push(`${file.name} ${e instanceof Error ? e.message : "could not be read."}`);
      }
    }
    try {
      if (players.length) open(players, false);
    } catch (e) {
      wrong.push(e instanceof Error ? e.message : "These files could not be read.");
    }
    setProblems(wrong);
    setBusy(false);
  };

  const example = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const response = await fetch("/data/watch-example.json");
      if (!response.ok) throw new Error();
      const e: Example = await response.json();
      const players = e.files.map((f) => {
        const [t, lat, lon] = [unpack(f.t), unpack(f.lat, 1e6), unpack(f.lon, 1e6)];
        return { name: f.name, fixes: t.map((v, i) => ({ t: e.start + v, lat: lat[i], lon: lon[i] })) };
      });
      open(players, true, e.halves.map((h) => ({ start: e.start + h.start, end: e.start + h.end })));
    } catch {
      setProblems(["The example could not be loaded. Check your connection and try again."]);
    }
    setBusy(false);
  };

  const wrongTimes = halves.some((w, i) => w.end - w.start < 300 || (i > 0 && w.start < halves[i - 1].end));
  const report = useMemo(() => {
    if (!loaded || wrongTimes) return null;
    try {
      return teamReport(loaded.tracks, halves, flip, loaded.tracks.map((t) => shifts[t.name]));
    } catch {
      return null;
    }
  }, [loaded, halves, flip, shifts, wrongTimes]);
  const pace = useMemo(() => (loaded && !wrongTimes ? halves.map((w) => teamPace(loaded.tracks, w, BLOCK)) : []), [loaded, halves, wrongTimes]);

  const players = useMemo(() => {
    const value = (p: PlayerReport) => p[sort.key] ?? -Infinity;
    return (report?.players ?? [])
      .filter((p) => p.minutes > 0)
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        const order = typeof x === "string" ? x.localeCompare(String(y), undefined, { numeric: true }) : x - Number(y);
        return sort.up ? order : -order;
      });
  }, [report, sort]);
  const player = players.find((p) => p.name === chosen) ?? players[0];

  const save = () => {
    const url = URL.createObjectURL(new Blob([toCsv(players)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "match-report.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const setTime = (half: number, edge: keyof Window, value: string) => {
    if (!value) return;
    setHalves(halves.map((w, i) => (i === half ? { ...w, [edge]: moment(value, w[edge]) } : w)));
  };
  const setShift = (name: string, edge: keyof Shift, value: string) =>
    setShifts({ ...shifts, [name]: { ...shifts[name], [edge]: value === "" ? undefined : Math.max(0, +value) } });

  const noisy = loaded?.tracks.filter((t) => t.jitter > NOISY).map((t) => t.name) ?? [];
  const sparse = loaded?.tracks.filter((t) => t.spacing > 1.5).map((t) => t.name) ?? [];
  const odd = report && (report.pitch.length < 85 || report.pitch.length > 125 || report.pitch.width < 42 || report.pitch.width > 95);

  return (
    <div>
      <div
        className={`watch-drop${over ? " is-over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files); }}
      >
        <div>
          <strong>Drop one GPX, TCX or CSV file per player</strong>
          <p>Garmin Connect and Strava both export GPX. Name each file after the player. Files are read in this browser and never uploaded.</p>
        </div>
        <div className="watch-actions">
          <button type="button" className="watch-primary" disabled={busy || !ready} onClick={() => picker.current?.click()}>Choose files</button>
          <button type="button" disabled={busy || !ready} onClick={() => void example()}>Try an example</button>
        </div>
        <input
          ref={picker} type="file" multiple hidden accept=".gpx,.tcx,.csv,.txt,.fit" aria-label="Watch files"
          onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) void read(files); }}
        />
      </div>
      <div aria-live="polite">
        {busy && <p className="watch-note">Reading the files…</p>}
        {problems.length > 0 && <ul className="watch-note is-bad">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      </div>

      {loaded && (
        <>
          {loaded.example && <p className="watch-note">Example: a real professional match (Metrica Sports sample game 2), turned into simulated watch files. The date and place are made up.</p>}
          <fieldset className="watch-times">
            <legend>Match times</legend>
            {halves.map((w, i) => (
              <div key={i}>
                <label>{i ? "Second half starts" : "Kick-off"}<input type="time" step={1} value={clock(w.start)} onChange={(e) => setTime(i, "start", e.target.value)} /></label>
                <label>{i || halves.length === 1 ? "Full time" : "Half-time"}<input type="time" step={1} value={clock(w.end)} onChange={(e) => setTime(i, "end", e.target.value)} /></label>
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                const [a, b] = halves;
                const half = (a.end - a.start) / 2;
                setHalves(b ? [{ start: a.start, end: b.end }] : [{ start: a.start, end: a.start + half - 300 }, { start: a.start + half + 300, end: a.end }]);
              }}
            >
              {halves.length === 2 ? "Use one period" : "Split into halves"}
            </button>
            {!loaded.example && <p>These are guesses from when the team was moving. Check them, because warm-ups count if they fall inside.</p>}
          </fieldset>
          {wrongTimes && <p className="watch-note is-bad" role="alert">Each half needs at least 5 minutes, and the second has to start after the first ends.</p>}
          {!wrongTimes && !player && <p className="watch-note is-bad" role="alert">No player has positions between these times.</p>}
        </>
      )}

      {report && player && (
        <>
          <div className="watch-heading">
            <h2>Players</h2>
            <div className="watch-actions">
              <button type="button" onClick={save}>Download CSV</button>
              <button type="button" onClick={() => window.print()}>Print</button>
            </div>
          </div>
          {noisy.length > 0 && <p className="watch-note">Poor GPS signal: {noisy.join(", ")}. Treat these distances as a few hundred metres either way.</p>}
          {sparse.length > 0 && <p className="watch-note">Not recording every second: {sparse.join(", ")}. Sprints and high-speed running will be too low. Turn on “every second” recording on the watch.</p>}
          <div className="watch-scroll" role="region" aria-label="Player table" tabIndex={0}>
            <table data-testid="players">
              <thead>
                <tr>
                  {COLUMNS.map((c) => (
                    <th key={c.key} scope="col" aria-sort={sort.key === c.key ? (sort.up ? "ascending" : "descending") : undefined}>
                      <button type="button" onClick={() => setSort({ key: c.key, up: sort.key === c.key ? !sort.up : c.key === "name" })}>
                        {c.label}{sort.key === c.key && <span aria-hidden="true">{sort.up ? " ↑" : " ↓"}</span>}
                      </button>
                      {c.hint && <small>{c.hint}</small>}
                    </th>
                  ))}
                  <th scope="col" className="no-print">On / off<small>match minute</small></th>
                </tr>
              </thead>
              <tbody>
                {players.map((p) => (
                  <tr key={p.name} className={p === player ? "is-chosen" : undefined}>
                    <th scope="row"><button type="button" aria-pressed={p === player} onClick={() => setChosen(p.name)}>{p.name}</button></th>
                    <td>{p.minutes.toFixed(0)}</td>
                    <td>{(p.distance / 1000).toFixed(1)}</td>
                    <td>{p.perMinute.toFixed(0)}</td>
                    <td>{p.highSpeed.toFixed(0)}</td>
                    <td>{p.sprints}</td>
                    <td>{(p.topSpeed * 3.6).toFixed(0)}</td>
                    <td>{p.fade === null ? "–" : signed(Math.round(p.fade * 100))}</td>
                    <td className="no-print watch-shift">
                      <input type="number" min={0} max={130} placeholder="0" aria-label={`${p.name} came on, minute`} value={shifts[p.name]?.on ?? ""} onChange={(e) => setShift(p.name, "on", e.target.value)} />
                      <input type="number" min={1} max={130} placeholder="end" aria-label={`${p.name} went off, minute`} value={shifts[p.name]?.off ?? ""} onChange={(e) => setShift(p.name, "off", e.target.value)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="watch-small">If a substitute’s watch was running on the bench, set the minute they came on or went off.{Object.values(shifts).some((s) => s.on !== undefined || s.off !== undefined) && <> <button type="button" onClick={() => setShifts({})}>Clear all</button></>}</p>

          <div className="watch-pitches">
            <figure>
              <figcaption><h3>Where {player.name} played</h3></figcaption>
              <Heat player={player} />
              <AttackArrow />
            </figure>
            <figure>
              <figcaption><h3>Average positions</h3></figcaption>
              <Pitch>
                {players.filter((p) => p.minutes >= 15).map((p) => {
                  const at = spot(p.mean);
                  return (
                    <g key={p.name} transform={`translate(${at.x} ${at.y})`} onClick={() => setChosen(p.name)} style={{ cursor: "pointer" }}>
                      <title>{p.name}</title>
                      <circle r={3.2} fill={p === player ? "var(--accent)" : "var(--panel2)"} stroke="var(--text)" strokeWidth={0.4} />
                      <text textAnchor="middle" dy={1} fontSize={2.9} fontWeight={700} fill={p === player ? "#10160e" : "var(--text)"}>{initials(p.name)}</text>
                    </g>
                  );
                })}
              </Pitch>
              <div className="watch-actions"><AttackArrow /><button type="button" className="no-print" onClick={() => setFlip(!flip)}>Turn the pitch around</button></div>
            </figure>
          </div>
          <p className="watch-small">
            The pitch was found from where the team ran: {report.pitch.length.toFixed(0)} × {report.pitch.width.toFixed(0)} m.
            {odd && " That is an unusual size, so positions may be off. It works best with at least eight players, and with warm-ups and bench time left out."}
          </p>
          <Pace pace={pace} halves={halves} />
        </>
      )}
    </div>
  );
}

const spot = (p: { x: number; y: number }) => ({ x: (p.x / PITCH.length + 0.5) * 120, y: (0.5 - p.y / PITCH.width) * 80 });

function Heat({ player }: { player: PlayerReport }) {
  const most = Math.max(...player.heat);
  const [w, h] = [120 / ZONES.x, 80 / ZONES.y];
  return (
    <Pitch>
      {player.heat.map((share, i) => share > 0 && (
        <rect key={i} x={(i % ZONES.x) * w} y={80 - (Math.floor(i / ZONES.x) + 1) * h} width={w} height={h} fill="var(--accent)" opacity={0.85 * Math.sqrt(share / most)}>
          <title>{(share * 100).toFixed(1)}% of their time</title>
        </rect>
      ))}
    </Pitch>
  );
}

function Pace({ pace, halves }: { pace: number[][]; halves: Window[] }) {
  const top = Math.max(1, ...pace.flat());
  const minutes = halves.map((w) => Math.round((w.end - w.start) / 60));
  const bars = pace.flatMap((half, h) => {
    const from = h ? minutes[0] : 0;
    return half.map((v, i) => ({ v, h, from: from + i * 5, to: i === half.length - 1 ? from + minutes[h] : from + i * 5 + 5 }));
  });
  return (
    <figure className="watch-pace">
      <figcaption><h3>Team work rate through the match</h3><p>Metres a minute for the average player, in 5-minute blocks</p></figcaption>
      <ol>
        {bars.map((b) => (
          <li key={`${b.h}-${b.from}`} className={b.h && b === bars.find((x) => x.h === b.h) ? "is-second" : undefined}>
            <span>{b.v.toFixed(0)}</span>
            <i style={{ height: `${(b.v / top) * 120}px` }} />
            <small>{b.from}–{b.to}</small>
          </li>
        ))}
      </ol>
    </figure>
  );
}
