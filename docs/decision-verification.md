# GamePlan Decision Studio verification

## Implementation
Six real Metrica Game 2 scenarios, precomputed causal freeze frames, responsive tactical replay, optional hardware-accelerated 3D, 1,000-trial worker simulation, player dragging and undo, a defensive-line slider, historical outcomes, local session summary, tactical export and route preservation. The shared studio identity extends to the match centre, scouting routes and research dashboard.

## Reproduction
Run npm ci, npm run decisions:prepare, npm test, npm run build, and npm run start -- -p 3123. With the server running, run npm run decisions:perf, npm run decisions:render and npm run decisions:capture. Run npm run decisions:bench and npm run decisions:eval for offline model checks. Set GAMEPLAN_PRODUCTION=1 for the Playwright production suite.

## Observed measurements
The development machine is an Intel Core i7-14700HX with Intel UHD Graphics under ANGLE D3D11. The local five-run desktop test recorded first decision readiness within 1.062 s, LCP within 0.660 s, transferred bytes within 674 KB, CLS 0.000397 and browser-worker computation p95 of 61.9 ms for 1,000 trials on the opening cross. The separate 18-option Node benchmark recorded p95 80.4 ms. The 1920 × 1080 hardware-accelerated 180-frame render test reported 59.88 FPS median and 16.7 ms p95.

The desktop results are local measurements, not simulated-network or physical-mobile results. Screenshots for six viewport sizes, a recorded replay demonstration, raw performance data, and the hardware render measurement are in artifacts/decision. The six screenshot widths matched their viewport widths.

## Known outstanding work
The original project contained no functioning ESLint script. The added ESLint configuration runs and exposes existing application-wide React compiler and TypeScript lint errors. The new Decision component's targeted lint check passed. Full visual redesigns of all historical scouting screens and lifelike player models remain outside the current implementation. Device-level mobile FPS requires a representative physical phone. The numeric render result is 0.12 FPS below the exact 60 FPS target, with p95 frame time below the 22 ms target.

## Final startup iteration
The initial decision is rendered from a small precomputed SVG and one causal freeze frame. The full replay studio and recording are loaded only when needed on mobile. The desktop still plays the introductory build-up automatically.

The final local five-run check recorded first decision readiness within 0.800 s, transfer within 479 KB, CLS 0 and opening-pass worker computation within 71.9 ms. Four LCP observations were between 356 and 480 ms; one observer reported no LCP entry. Cold selection-to-result wall time ranged from 451 to 1,083 ms including module and replay loading.

Lighthouse 13 mobile simulation (standard default throttling) scored 80 performance and 100 accessibility with the browser GPU enabled. With GPU disabled, it scored 79 performance and 100 accessibility. The performance target of 90 remains unmet after multiple measured startup improvements. Raw reports are archived as lighthouse-mobile-accelerated.json and lighthouse-mobile.json.

The final hardware render rerun measured 59.88 FPS median and 16.8 ms p95 at 1920 × 1080. The final visual checks use the actual running application and all six viewport sizes.

## Match Centre and replay follow-up

Each of the six scenarios has an authored camera position. It settles on the passer and eligible receivers at the decision frame, then follows the recorded ball during the reveal. The six framing tests project the jersey labels through the actual Three.js camera at a narrower 1.35 aspect ratio. The articulated models bend at knees and elbows, with the gait clock following replay time. Player positions and velocities still come from the source tracking.

The Match Centre keeps the same Three.js canvas, feed and timeline mounted across all analysis tabs. Analysts can widen or close the panel and seek with the arrow, Home and End keys on the timeline. The team directory supports name and competition filtering and links to the original dossiers.

The end-to-end suite exercises all six annotated outcomes and confirms that the same live pitch canvas stays connected when the analysis panels change.

## Follow-up performance and verification

The production build passed all 19 unit tests. The browser checks covered desktop and mobile decisions, all six recorded outcomes, the Scout directory, keyboard seeking, and keeping the canvas connected while switching the Live Mode analysis panel. 

Five cold local browser contexts measured 238,385 transferred bytes before the decision was ready. Decision readiness took 628–734 ms, visible selection feedback took 19.7–25.8 ms, and the opening-cross worker computation took 59.5–76.8 ms for 1,000 trials. CLS was 0 in those runs. Four LCP observations measured 336–448 ms. One run did not return an LCP entry. These local measurements used a 1440 × 900 headless Chromium viewport with reduced motion.

Reusing the shadow map between tracking samples restored frame pacing after the player articulation change. At 1920 × 1080, three warmed runs on Intel UHD Graphics produced 540 animation-frame intervals, 59.88 median FPS, and 16.8 ms p95. The three p95 results were 16.8, 16.8 and 16.7 ms. The raw median is 0.12 FPS below the 60 FPS target.

The follow-up Lighthouse mobile simulation scored 79 for performance and 100 for accessibility. The 90 performance target remains open. Physical-phone rendering has yet to be measured. Source positions and trajectories remain measured values. Player pose, camera movement and shadows are reconstructions.
