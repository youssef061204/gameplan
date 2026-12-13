"""TOUCHLINE live server: GPU computer vision on a live (or recorded) video source, streamed to
the GamePlan Live Mode page as touchline.gamestate/v1 frames over WebSocket.

  python pipeline/touchline/live_server.py --source rtsp://host/stream --calib calib.json
  python pipeline/touchline/live_server.py --source 0                    # capture card / webcam
  python pipeline/touchline/live_server.py --source https://.../index.m3u8
  python pipeline/touchline/live_server.py --source match.mp4 --realtime
  python pipeline/touchline/live_server.py --replay 2                    # simulated live (Metrica game 2)
  python pipeline/touchline/live_server.py --source clip.webm --bench 600  # throughput benchmark only

Then open Live Mode -> Source -> Live tracking feed -> ws://localhost:8765.

Pipeline per frame: YOLO (Ultralytics, COCO person + sports ball, optionally on NxN tiles) -> ByteTrack ->
on-grass filter -> torso-colour team model (k-means) -> homography to pitch metres -> JSON.
Calibration file: {"image": [[x,y] x4], "pitch": [[X,Y] x4]} in pixels / metres (origin centre spot).
Without it positions are an uncalibrated linear stretch and frames carry calibrated=false.
Only analyse streams you are authorised to use.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import threading
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def green_fraction(img, x0, y0, x1, y1):
    h, w = img.shape[:2]
    x0, x1 = max(0, int(x0)), min(w, int(x1))
    y0, y1 = max(0, int(y0)), min(h, int(y1))
    if x1 <= x0 or y1 <= y0:
        return 0.0
    p = img[y0:y1, x0:x1].astype(int)
    b, g, r = p[..., 0], p[..., 1], p[..., 2]
    return float(((g > r + 12) & (g > b + 8) & (g > 50)).mean())


def torso_color(img, box):
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    p = img[int(y0 + 0.18 * h):int(y0 + 0.5 * h), int(x0 + 0.25 * w):int(x0 + 0.75 * w)].reshape(-1, 3).astype(float)
    if len(p) == 0:
        return None
    b, g, r = p[:, 0], p[:, 1], p[:, 2]
    keep = ~((g > r + 12) & (g > b + 8))
    if keep.sum() < 4:
        return None
    return p[keep].mean(0)


class TeamModel:
    """Online 3-cluster k-means on torso colours; the two largest clusters are the teams."""

    def __init__(self):
        self.buf: list[np.ndarray] = []
        self.centers: np.ndarray | None = None
        self.n = 0

    def update(self, cols):
        self.buf.extend(cols)
        self.buf = self.buf[-900:]
        self.n += 1
        if len(self.buf) >= 40 and (self.centers is None or self.n % 25 == 0):
            from sklearn.cluster import KMeans
            km = KMeans(3, n_init=3, random_state=0).fit(np.array(self.buf))
            order = np.argsort(-np.bincount(km.labels_, minlength=3))
            c = km.cluster_centers_[order]
            if self.centers is not None:
                p = self.centers
                if np.linalg.norm(c[0] - p[1]) + np.linalg.norm(c[1] - p[0]) < np.linalg.norm(c[0] - p[0]) + np.linalg.norm(c[1] - p[1]):
                    c = c[[1, 0, 2]]
            self.centers = c

    def label(self, col):
        if self.centers is None or col is None:
            return -1
        return int(np.argmin(np.linalg.norm(self.centers - col, axis=1)))


class Vision:
    def __init__(self, weights: str, calib: str | None, imgsz: int, tiles: int = 1):
        import cv2
        from types import SimpleNamespace
        from ultralytics import YOLO
        from ultralytics.trackers.byte_tracker import BYTETracker
        self.cv2 = cv2
        self.model = YOLO(weights)
        self.imgsz = imgsz
        self.tiles = tiles
        # ByteTrack fed with our own (optionally tiled) detections
        self.tracker = BYTETracker(SimpleNamespace(track_high_thresh=0.15, track_low_thresh=0.08, new_track_thresh=0.15, track_buffer=30, match_thresh=0.8, fuse_score=True))
        self.H = None
        if calib:
            c = json.loads(Path(calib).read_text())
            self.H, _ = cv2.findHomography(np.array(c["image"], np.float32), np.array(c["pitch"], np.float32))
        self.teams = TeamModel()
        self.votes: dict[int, np.ndarray] = {}
        self.ball = None

    def to_pitch(self, pts, w, h):
        pts = np.asarray(pts, np.float32).reshape(-1, 2)
        if self.H is not None:
            return self.cv2.perspectiveTransform(pts[None], self.H)[0]
        return np.stack([(pts[:, 0] / w - 0.5) * 105, (pts[:, 1] / h - 0.5) * 68], 1)

    def detect(self, frame):
        """YOLO on the full frame or on overlapping tiles (for small, distant players), merged by NMS."""
        import torch
        import torchvision
        h, w = frame.shape[:2]
        regions = [(0, 0, w, h)]
        if self.tiles > 1:
            n, ov = self.tiles, 0.15
            tw, th = w / n, h / n
            regions = [(int(max(0, gx * tw - ov * tw)), int(max(0, gy * th - ov * th)), int(min(w, (gx + 1) * tw + ov * tw)), int(min(h, (gy + 1) * th + ov * th))) for gy in range(n) for gx in range(n)]
        crops = [frame[y0:y1, x0:x1] for x0, y0, x1, y1 in regions]
        out = []
        for (x0, y0, _, _), r in zip(regions, self.model.predict(crops, classes=[0, 32], imgsz=self.imgsz, conf=0.15, verbose=False)):
            if len(r.boxes):
                d = r.boxes.data.cpu().numpy().copy()
                d[:, [0, 2]] += x0
                d[:, [1, 3]] += y0
                out.append(d)
        if not out:
            return np.zeros((0, 6), np.float32)
        d = np.concatenate(out)
        keep = torchvision.ops.batched_nms(torch.tensor(d[:, :4]), torch.tensor(d[:, 4]), torch.tensor(d[:, 5]), 0.5).numpy()
        return d[keep]

    def process(self, frame, t):
        from ultralytics.engine.results import Boxes
        h, w = frame.shape[:2]
        det = self.detect(frame)
        agents, ball = [], None
        balls = det[det[:, 5] == 32]
        if len(balls):
            b = balls[balls[:, 4].argmax()]
            ball = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, float(b[4]))
        persons = det[det[:, 5] == 0]
        # keep plausible players: not huge (foreground crowd) and standing on grass
        if len(persons):
            bw, bh = persons[:, 2] - persons[:, 0], persons[:, 3] - persons[:, 1]
            ok = [bh[k] < 0.4 * h and green_fraction(frame, b[0] - 0.3 * bw[k], b[3] - 0.15 * bh[k], b[2] + 0.3 * bw[k], b[3] + 0.25 * bh[k]) >= 0.3 for k, b in enumerate(persons)]
            persons = persons[np.array(ok, bool)]
        self.last_dets = len(persons)
        # tiny players on a moving camera barely overlap between frames, so ByteTrack associates
        # on boxes inflated INFLATE x around their centres; they are deflated again afterwards
        INFLATE = 3.0
        if len(persons):
            big = persons.copy()
            cx, cy = (big[:, 0] + big[:, 2]) / 2, (big[:, 1] + big[:, 3]) / 2
            hw, hh = (big[:, 2] - big[:, 0]) * INFLATE / 2, (big[:, 3] - big[:, 1]) * INFLATE / 2
            big[:, 0], big[:, 2], big[:, 1], big[:, 3] = cx - hw, cx + hw, cy - hh, cy + hh
            tr = self.tracker.update(Boxes(big, (h, w)), frame)
        else:
            tr = self.tracker.update(Boxes(np.zeros((0, 6), np.float32), (h, w)), frame)
        if len(tr):
            tr = tr.copy()
            cx, cy = (tr[:, 0] + tr[:, 2]) / 2, (tr[:, 1] + tr[:, 3]) / 2
            hw, hh = (tr[:, 2] - tr[:, 0]) / INFLATE / 2, (tr[:, 3] - tr[:, 1]) / INFLATE / 2
            tr[:, 0], tr[:, 2], tr[:, 1], tr[:, 3] = cx - hw, cx + hw, cy - hh, cy + hh
            xyxy, ids, conf, cls = tr[:, :4], tr[:, 4].astype(int), tr[:, 5], np.zeros(len(tr), int)
            people = []
            for b, c, s, i in zip(xyxy, cls, conf, ids):
                if c == 32:
                    if ball is None or s > ball[2]:
                        ball = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, float(s))
                    continue
                bw, bh = b[2] - b[0], b[3] - b[1]
                if i < 0:
                    continue
                people.append((b, s, i, torso_color(frame, b)))
            self.teams.update([p[3] for p in people if p[3] is not None])
            feet = self.to_pitch([((b[0] + b[2]) / 2, b[3]) for b, *_ in people], w, h) if people else []
            for (b, s, i, col), (x, y) in zip(people, feet):
                lab = self.teams.label(col)
                v = self.votes.setdefault(int(i), np.zeros(3))
                if lab >= 0:
                    v[lab] += 1
                team = "unknown" if v.sum() < 2 or v.argmax() == 2 else ("home" if v.argmax() == 0 else "away")
                agents.append({"id": f"Y{int(i)}", "team": team, "x": round(float(x), 2), "y": round(float(y), 2), "conf": round(float(s), 2), "measured": True})
        out_ball = None
        if ball:
            bx, by = self.to_pitch([ball[:2]], w, h)[0]
            out_ball = {"x": round(float(bx), 2), "y": round(float(by), 2), "measured": True, "conf": round(ball[2], 2)}
            self.ball = (bx, by, t)
        elif self.ball and t - self.ball[2] < 0.6:
            out_ball = {"x": round(float(self.ball[0]), 2), "y": round(float(self.ball[1]), 2), "measured": False, "conf": 0.3}
        return agents, out_ball


def capture_frames(source, realtime, start=0.0):
    """Yield (t, frame). Live sources run at their own pace; files optionally at real time."""
    import cv2
    src = int(source) if source.isdigit() else source
    cap = cv2.VideoCapture(src)
    if not cap.isOpened():
        raise SystemExit(f"cannot open source {source}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    is_file = Path(str(source)).exists() or (cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) > 0
    k = 0
    if start and is_file:
        cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
        k = int(start * fps)
    t0 = time.perf_counter() - k / fps
    misses = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            if is_file:
                return
            misses += 1  # stream hiccup: reconnect with backoff, never invent frames
            time.sleep(min(5, 0.2 * 2 ** min(misses, 5)))
            cap.release()
            cap = cv2.VideoCapture(src)
            continue
        misses = 0
        t = k / fps if is_file else time.perf_counter() - t0
        k += 1
        if is_file and realtime:
            lag = t - (time.perf_counter() - t0)
            if lag > 0:
                time.sleep(lag)
            elif lag < -0.2:
                continue  # behind real time: drop the frame, like a live system would
        yield t, frame


def replay_frames(game):
    """Simulated live from the prepared Metrica chunks (no CV), for testing the network path."""
    meta = json.loads((ROOT / "public" / "data" / "touchline" / f"g{game}" / "meta.json").read_text())
    S = len(meta["players"]) + 1
    t0 = time.perf_counter()
    for k in range(meta["chunks"]):
        raw = (ROOT / "public" / "data" / "touchline" / f"g{game}" / f"c{k}.bin").read_bytes()
        n = len(raw) // (1 + S * 4)
        per = np.frombuffer(raw[:n], np.int8)
        arr = np.frombuffer(raw[n:], "<i2").reshape(n, S, 2)
        for j in range(n):
            t = (k * meta["chunkSeconds"] * meta["hz"] + j) / meta["hz"]
            lag = t - (time.perf_counter() - t0)
            if lag > 0:
                time.sleep(lag)
            agents = [{"id": p["id"], "team": p["team"], "jersey": p["jersey"], "x": arr[j, s, 0] / 100, "y": arr[j, s, 1] / 100}
                      for s, p in enumerate(meta["players"]) if arr[j, s, 0] != -32768]
            b = arr[j, S - 1]
            ball = None if b[0] == -32768 else {"x": b[0] / 100, "y": b[1] / 100, "measured": True}
            yield {"t": t, "period": int(per[j]), "agents": agents, "ball": ball}, meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", help="rtsp/http(s)/hls URL, device index or file")
    ap.add_argument("--replay", type=int, help="simulated live from Metrica game N")
    ap.add_argument("--calib", help="calibration JSON")
    ap.add_argument("--weights", default="yolov8s.pt")
    ap.add_argument("--imgsz", type=int, default=960)
    ap.add_argument("--tiles", type=int, default=2, help="NxN overlapping tiles for small players (1 = full frame)")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--realtime", action="store_true", help="pace a file source at real time (drop frames when behind)")
    ap.add_argument("--bench", type=int, default=0, help="process N frames, write results/cv_bench.json and exit")
    ap.add_argument("--start", type=float, default=0, help="seconds to skip at the start of a file")
    a = ap.parse_args()

    if a.bench:
        return bench(a)

    import websockets
    clients: set = set()
    loop = asyncio.new_event_loop()
    info = {"type": "info", "match": {"id": "live", "title": a.source or f"Metrica game {a.replay} (server replay)", "source": "GamePlan live server",
                                      "hz": 0, "pitch": {"length": 105, "width": 68},
                                      "teams": {"home": {"name": "Team A", "color": "#f43f5e"}, "away": {"name": "Team B", "color": "#38bdf8"}},
                                      "attack": {"home": {}, "away": {}}}}

    def broadcast(msg):
        data = json.dumps(msg, separators=(",", ":"))
        for ws in list(clients):
            asyncio.run_coroutine_threadsafe(ws.send(data), loop)

    def producer():
        if a.replay:
            first = True
            for f, meta in replay_frames(a.replay):
                if first:
                    info["match"].update({"attack": meta["attack"], "goalkeepers": meta["goalkeepers"], "hz": meta["hz"]})
                    first = False
                broadcast({"type": "frame", "frame": f, "sentAt": int(time.time() * 1000)})
            return
        vis = Vision(a.weights, a.calib, a.imgsz, a.tiles)
        for t, frame in capture_frames(a.source, a.realtime, a.start):
            if t < a.start:
                continue
            t1 = time.perf_counter()
            agents, ball = vis.process(frame, t)
            ms = (time.perf_counter() - t1) * 1000
            broadcast({"type": "frame", "sentAt": int(time.time() * 1000), "frame": {
                "t": round(t, 3), "period": 1, "agents": agents, "ball": ball,
                "meta": {"latencyMs": round(ms, 1), "calibrated": vis.H is not None, "detector": f"{a.weights} + ByteTrack"}}})

    async def handler(ws):
        clients.add(ws)
        await ws.send(json.dumps(info))
        try:
            await ws.wait_closed()
        finally:
            clients.discard(ws)

    async def serve():
        async with websockets.serve(handler, "0.0.0.0", a.port):
            print(f"touchline live server on ws://localhost:{a.port}")
            threading.Thread(target=producer, daemon=True).start()
            await asyncio.Future()

    asyncio.set_event_loop(loop)
    loop.run_until_complete(serve())


def bench(a):
    import torch
    vis = Vision(a.weights, a.calib, a.imgsz, a.tiles)
    lat, people, balls, dets = [], [], 0, []
    n = 0
    t_start = None
    for t, frame in capture_frames(a.source, False, a.start):
        if t < a.start:
            continue
        t1 = time.perf_counter()
        agents, ball = vis.process(frame, t)
        if t_start is None:
            t_start = time.perf_counter()  # exclude model warm-up from throughput
        lat.append((time.perf_counter() - t1) * 1000)
        people.append(len(agents))
        dets.append(getattr(vis, "last_dets", 0))
        balls += ball is not None and ball["measured"]
        n += 1
        if n >= a.bench:
            break
    wall = time.perf_counter() - t_start
    res = {
        "clip": f"{Path(a.source).name} from {a.start:.0f} s, {n} frames", "weights": a.weights, "imgsz": a.imgsz, "tiles": a.tiles,
        "hardware": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
        "fps": round((n - 1) / wall, 1), "latency_ms_p50": round(float(np.median(lat[1:])), 1), "latency_ms_p95": round(float(np.percentile(lat[1:], 95)), 1),
        "mean_detections_on_grass": round(float(np.mean(dets)), 1), "mean_players_on_grass": round(float(np.mean(people)), 1), "ball_candidate_share": round(balls / n, 3),
        "note": "Throughput and detection counts only, on handheld fan footage from the stands where players are ~15 px tall. Accuracy (mAP/HOTA/IDF1) needs labelled football video and is not reported; ball candidates are unverified.",
    }
    out = ROOT / "pipeline" / "touchline" / "results" / "cv_bench.json"
    out.write_text(json.dumps(res, indent=1))
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
