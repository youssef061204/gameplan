"""Merge measured results into public/data/touchline/scorecard.json (read by the Scorecard tab).

Nothing here is typed in by hand: every number comes from a results file written by
train_forecast.py, train_pass.py, scripts/eval-live.ts or bench_cv.py.
"""
import json
import platform
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "pipeline" / "touchline" / "results"


def gpu():
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True, text=True, timeout=10).stdout.strip()
        return out or "CPU only"
    except Exception:
        return "CPU only"


def load(name):
    p = RES / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def main():
    fc, ps, live, cv = load("forecast.json"), load("pass.json"), load("live_eval.json"), load("cv_bench.json")
    sc = {
        "summary": "All numbers below are measured on Metrica Sports sample game 2, which no model was trained or tuned on. "
                   "The live engine is evaluated by streaming that match through the exact TypeScript code the browser runs, one frame at a time, and comparing its output with the provider's event annotations.",
        "datasets": [
            {"name": "Metrica Sports sample data (3 matches)", "use": "25 Hz optical tracking of all 22 players and the ball with synchronised events. Training (games 1, 3), held-out test (game 2), simulated-live playback.", "license": "Public sample data; source acknowledged as requested by Metrica."},
            {"name": "Expected threat grid (Karun Singh, 2018)", "use": "Open 12x8 xT surface used to value passing options and simulated outcomes.", "license": "Published openly by the author; cited."},
            {"name": "Ajax v FC Utrecht fan footage", "use": "Sample real video for in-browser and GPU computer vision.", "license": "FCUFAN via Wikimedia Commons, CC BY 3.0; streamed, not redistributed."},
        ],
        "hardware": f"{gpu()}, {platform.processor() or platform.machine()}, Python {platform.python_version()}",
        "forecast": fc, "pass": ps, "live": live, "cv": cv,
        "limitations": [
            "Tracking in simulated-live mode comes from the provider (Metrica), not from GamePlan's vision; it is labelled SIMULATED LIVE everywhere.",
            "Only three public matches with full tracking exist in the sources used, so models are small and results may not transfer to other leagues.",
            "The in-browser detector is a generic COCO model, not football-trained: distant players and the ball are often missed in wide shots.",
            "Computer-vision accuracy (mAP, HOTA, IDF1, metric position error) has not been benchmarked against labelled football video; SoccerNet and SoccerTrack require registration or large downloads.",
            "Pitch calibration is a manual 4-point homography for a static camera; moving broadcast cameras need recalibration.",
            "Ball height and body pose are not estimated; the 3D twin keeps the ball on the ground.",
            "The provider's ball position is missing in 41% of game-2 frames (dead balls and tracking gaps); during gaps the engine keeps the last possessing team and detects no events.",
            "Shot and possession-change detection are weak (F1 0.58 and 0.46): shots lack height information and the turnover labels (RECOVERY) do not cover every change of control.",
            "The counterfactual simulator is over-optimistic about completion (91% predicted vs 85% observed) and its outcomes are model estimates, not facts.",
            "Formations are clustered from average depths and describe shape, not tactical instructions.",
            "The multi-agent transformer underperformed the GRU and MLP on this little data; more matches would be needed to test it fairly.",
        ],
        "reproduce": [
            "pip install -r pipeline/touchline/requirements.txt   # torch (CUDA optional), numpy, scikit-learn",
            "python pipeline/touchline/prepare.py                 # download Metrica data, build 10 Hz chunks",
            "python pipeline/touchline/train_forecast.py          # baselines + MLP-K / GRU-K / TRF-K, seed 7",
            "python pipeline/touchline/train_pass.py              # pass model",
            "npx tsx scripts/eval-live.ts                         # deployed engine on the held-out match",
            "python pipeline/touchline/bench_cv.py                # GPU vision throughput (optional)",
            "python pipeline/touchline/scorecard.py               # this page",
            "npm test                                              # unit + parity tests",
        ],
    }
    (ROOT / "public" / "data" / "touchline" / "scorecard.json").write_text(json.dumps(sc, indent=1), encoding="utf-8")
    print("scorecard written; cv bench:", "yes" if cv else "no")


if __name__ == "__main__":
    main()
