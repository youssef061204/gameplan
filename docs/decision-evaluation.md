# Decision evaluation

Run npm run decisions:eval for the receiver-choice check using Metrica Game 2. Of 964 annotated passes, 686 have a matching detected ball carrier and legal tracked receiver at the causal pre-pass instant. The remaining 278 are excluded.

| Ranking rule | Top 1 | Top 3 |
| --- | ---: | ---: |
| Expected net threat | 19.97% | 62.68% |
| Shortest pass | 30.76% | 71.87% |
| Estimated completion | 3.94% | 48.69% |

Receiver agreement measures historical choices. The model was not fitted to this match.

Run npm run decisions:bench to measure the 18 scenario/receiver combinations at 1,000 rollouts each. The optimized Node implementation measured 80.40 ms p95 on the development Windows machine (initial run 331.27 ms). Browser-worker timings, rendering FPS and physical-device measurements require separate verification.
