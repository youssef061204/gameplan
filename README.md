# GamePlan ⚽🧠

## Match report from GPS watches

Coaches can turn their players' running-watch files (GPX, TCX or CSV) into a match report at `/watch`: distance, work rate, sprints, heatmaps, average positions and who faded in the second half. It corrects for GPS wobble, guesses kick-off and half-time, prints, and exports to a spreadsheet. Files never leave the browser.

On an unseen professional match with simulated watches, distance was off by **55 m in 8,236 m** per player, against 480 m for adding up the positions. With poor signal it was 152 m against 3,974 m. High-speed running reads about 16% low, top speed is rough, and no real watch has been checked against cameras yet. [Method, accuracy and limits](docs/watch-report.md)

![Match report](artifacts/watch/report.png)

## The Decision

Freeze six real football attacks and choose the next pass. Watch the recorded outcome, compare estimated passing lanes, then reshape the defence and rerun 1,000 physics trials. Open analysis beside the live pitch or find a team in the Scout directory.

![Decision studio](artifacts/decision/01-decision.png)

[Watch the application demonstration](artifacts/decision/decision-demo.webm) ? [Verification and benchmarks](docs/decision-verification.md) ? [Receiver-choice evaluation](docs/decision-evaluation.md)


**Machine-learned soccer tactics intelligence.** GamePlan reads every pass, press and shot from Europe's top leagues. It discovers the tactical styles teams actually play, measures which styles beat which, and generates a game plan against any opponent.

Built on **1,551 matches**, **3,102 tactical fingerprints** and **36,419 shot-ending attacking moves** from [StatsBomb Open Data](https://github.com/statsbomb/open-data) (Big-5 leagues, 2015/16).

## Features

| | |
|---|---|
| **Live Mode** | Track a match live: 3D digital twin, pitch control, trained forecasts, counterfactual simulation, grounded AI analyst. [Details below](#live-mode-touchline-engine). |
| **GamePlan AI** | Pick your team and an opponent. GamePlan simulates every style you could play against the opponent's real style mix and recommends the plan with the most expected points. It also writes a scouting brief. |
| **Match Board** | Both teams' typical XIs on one pitch, with player cards (GamePlan ratings from per-90 percentiles), key 1v1 duels across the pitch, the midfield battle, and plain-English strengths, weaknesses and how to beat each side. |
| **Live Lab: Match Replay** | Link any of the 1,551 games (or paste a StatsBomb match ID) and replay it on an animated pitch. You get a live score, stats, xG race, momentum, commentary, key moments to jump to, and **live AI style classification** with coaching notes as the game unfolds. Events stream straight from StatsBomb's open data. |
| **Live Lab: Video Analysis** | Upload a match video or paste a direct video link. **In-browser computer vision** (TensorFlow.js COCO-SSD, tiled for small players) detects players and the ball, splits the teams by k-means on kit colour, tracks them, and builds a live 2D tactical board, heatmaps, width/depth/compactness, defensive line, formation estimate and possession. Optional 4-point pitch calibration (homography) gives real metres, and you can download a JSON report. Footage never leaves the browser. Includes an instant **simulated El Clásico tracking demo** and a real **Ajax v FC Utrecht** footage sample (Wikimedia Commons, CC BY 3.0). |
| **Matchup Matrix** | Style-vs-style results, adjusted for team strength (Elo and xG), so it measures the tactics rather than the talent. Includes a counter-tactic cheat sheet, the teams that beat each style, and formation-vs-formation results. |
| **Tactical Styles** | 7 archetypes found by unsupervised clustering of 17 tactical features (PPDA, press height, line height, directness, width, crossing, counter-attacks…). |
| **Team dossiers** | Fingerprint radar, pass network, touch/press/defensive heatmaps, shot map, a match-by-match style timeline, signature moves, Achilles heel and tactical twins. |
| **Playbooks** | 14 attacking patterns mined by clustering resampled possession paths, each drawn on a pitch with its specialist teams. |
| **Tactical DNA map** | PCA projection of every team's style. Teams close together play alike. |
| **Model Lab** | Methodology, cross-validated metrics, and the honest results, including where tactics don't add predictive power. |

## Live Mode (Touchline engine)

`/livemode` tracks a match **as it happens** and rebuilds it as an interactive 3D digital twin. Every source feeds one causal engine, one frame at a time, so no model can see the future:

| Source | Label in the UI | What produces the positions |
|---|---|---|
| Metrica Sports sample games 1–3 (25 Hz optical tracking) replayed on a wall clock | **SIMULATED LIVE** | the provider's tracking, not GamePlan vision |
| Share a tab (an authorised broadcast), a camera / capture card, an HLS `.m3u8` or MP4 URL, a file | **LIVE INFERENCE** | in-browser COCO-SSD + tracker + homography |
| WebSocket feed, e.g. `npm run live-server -- --source rtsp://...` on your GPU | **LIVE FEED** | YOLOv8 + ByteTrack (Python, CUDA) |

**Match Centre:** 3D stadium twin with 7 cameras (broadcast, tactical, free, sideline, behind goal, follow, estimated player view), animated avatars driven by tracked speed and heading, trails, pass options, defensive lines, pitch control. DVR playback: pause, rewind and replay while the live edge keeps moving, then jump back to LIVE. Synced with the video for vision sources.
**Tactical Lab:** Spearman (2018) pitch control, passing lanes from the trained pass model, defensive gaps, team shape, overloads, pass network, formations, line height over time.
**Futures Arena:** trained multi-modal forecasts (6 futures per player, 1–5 s) with calibrated confidence circles; freeze a moment, drag players or shift a whole unit, and simulate any pass 400 times with physical constraints, interception, offside and xT value. Observed vs alternative.
**Players:** distance, high-speed running, sprints, top speed, speed zones, heatmaps, passes and pressing from GamePlan's own event detection.
**AI Analyst:** questions are routed to named tools over the tracking data; every answer cites timestamps (click to jump), player ids and measured values. Optional local LLM rephrasing via Ollama; no paid API.
**Scorecard:** every number is measured on Metrica game 2, which no model was trained or tuned on.

### Measured results (held-out match)

| | Result |
|---|---|
| Forecast error at 3 s, players | constant velocity 3.14 m → **MLP-K 2.44 m** (deployed) / GRU-K 2.25 m; transformer 2.84 m (negative result) |
| Forecast calibration | 90 % circles contain 92 % of positions at 3 s |
| Pass completion model | **AUC 0.834**, Brier 0.104 (distance-only 0.610) on 1,137 held-out passes |
| Completed-pass detection from tracking | precision 0.83, recall 0.78, **F1 0.81** (964 labels) |
| Possession team accuracy | **95 %** at 1,221 annotated on-ball events |
| Pitch control at completed-pass destinations | passing team controls 96 % of them |
| Shot / possession-change detection | F1 0.58 / 0.46 (weak; see limitations) |
| Latency | engine 0.009 ms/frame, pitch control 2.1 ms, forecast 3.3 ms (JS); GPU server ~17 fps on 1080p with 2×2 tiles (RTX 5050 laptop) |

Reproduce everything (≈15 min on a laptop GPU, CPU works too):

```bash
pip install -r pipeline/touchline/requirements.txt
npm run touchline      # prepare data, train forecasters + pass model, evaluate the live engine, write the scorecard
npm test               # unit tests incl. PyTorch↔TypeScript parity and the no-lookahead guarantee
npm run test:e2e       # Playwright: live clock, DVR, tabs, grounded analyst
```

Connect a real feed: `npm run live-server -- --source rtsp://camera/stream --calib calib.json` (also accepts a device index, an HLS URL or a file with `--realtime`), or `--replay 2` to stream a match over the network. Then **Source → Live tracking feed → ws://localhost:8765**. Calibration JSON: `{"image": [[x,y]×4], "pitch": [[X,Y]×4]}` with pitch metres centred on the centre spot.

Frame schema (`touchline.gamestate/v1`, [lib/touchline/schema.ts](lib/touchline/schema.ts)): `{ t, period, agents: [{ id, team, x, y, conf, measured }], ball: { x, y, measured } | null }`. Identities are never guessed: vision tracks are anonymous (`T12`), and coasted positions through occlusions are flagged `measured: false`.

**Limitations.** Only three public matches with full tracking were available, so models are small. The browser detector is generic (COCO), not football-trained; on handheld fan footage the GPU server finds ~4 players per frame but holds under one confirmed track. CV accuracy (mAP/HOTA/IDF1) has not been benchmarked on labelled football video. Calibration is a manual 4-point homography for a static camera. Ball height and body pose are not estimated. The pass simulator is over-optimistic (91 % predicted vs 85 % observed). Counterfactual outcomes are model estimates, not facts.

Data: Metrica Sports sample data (github.com/metrica-sports/sample-data), acknowledged as requested. xT grid: Karun Singh (2018).

## How it works

```
StatsBomb events ──► pipeline/extract.py ──► compact per-match summaries (features, networks, heatmaps,
                                              lineups, player stats, shot chains)
                 ──► pipeline/model.py   ──► public/data/*.json
                       • K-means style discovery + Hungarian archetype naming
                       • Elo + expected-points model → strength-adjusted residuals
                       • shrunk style-vs-style matchup matrix
                       • multinomial logistic "GamePlan" model (Elo, venue, style × style)
                       • time-split pre-match test: Elo vs Elo + rolling tactical profile
                       • K-means over arc-length-resampled possession chains (playbooks)
                       • role-based player ratings, typical XI, PCA "DNA" map, cosine twins
                 ──► Next.js app (static) renders everything; the GamePlan model runs in the browser
```

## Run locally

```bash
npm install
npm run dev            # http://localhost:3000 (pre-built data is committed in public/data)
```

Rebuild the data from scratch (≈5 min download, needs Python 3.10+):

```bash
pip install numpy scikit-learn scipy
npm run pipeline       # python pipeline/extract.py && python pipeline/model.py
```

## Caveats

Styles are measured from how a team actually played in each match, so game state matters: teams that fall behind push forward. Matchup edges are associations, not proof of cause. Player ratings come only from event data. See the Model Lab page for details.

## Data & attribution

Sample video: "[FCUFAN] Ajax-FC Utrecht | Awayday" by FCUFAN via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Ajax_v_Utrecht_Dec_2024_edited.webm), CC BY 3.0 (streamed, not redistributed).

Data provided by **StatsBomb** under the [StatsBomb Open Data user agreement](https://github.com/statsbomb/open-data/blob/master/LICENSE.pdf). GamePlan is an independent project and is not affiliated with StatsBomb, any league, club or video game.

## The Decision

Open the home page for six historical match decisions from Metrica Game 2. Select a receiver, reveal the recorded play, and change the outfield defensive line to run 1,000 seeded counterfactual pass trials in a browser worker. The original overview is available at /overview.

Generate the scenario files from the committed 10 Hz tracking chunks with npm run decisions:prepare. The generator initializes each decision using only the preceding eight seconds of tracking and validates the detected ball carrier and available receivers. The outcome comes from the provider's annotations. The calibrated pass model and physics simulator report distinct estimates, and the latter's possession retention includes recovered loose balls.
