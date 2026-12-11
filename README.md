# GamePlan ⚽🧠

**Machine-learned soccer tactics intelligence.** GamePlan reads every pass, press and shot from Europe's top leagues. It discovers the tactical styles teams actually play, measures which styles beat which, and generates a game plan against any opponent.

Built on **1,551 matches**, **3,102 tactical fingerprints** and **36,419 shot-ending attacking moves** from [StatsBomb Open Data](https://github.com/statsbomb/open-data) (Big-5 leagues, 2015/16).

## Features

| | |
|---|---|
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
