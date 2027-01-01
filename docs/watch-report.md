# Match report from GPS watches

`/watch` turns one GPX, TCX or CSV file per player into a match report: minutes, distance, work rate, high-speed running, sprints, top speed, second-half change, heatmaps and average positions. Everything runs in the browser and no file is uploaded.

## How it works

1. **Smoothing.** A watch notes a position about once a second, a few metres off. Adding up the positions counts that wobble as running. Each track goes through a Kalman smoother whose strength comes from the file's own jitter, measured where the player is hardly moving.
2. **Pitch.** The smallest rectangle around where the team ran gives the pitch's place, angle and size.
3. **Match times.** Kick-off, half-time and full time are guessed from when the team moves and rests. The coach can correct them, and set when substitutes came on or went off.

Sprints are spells above 25.2 km/h that last at least a second. High-speed running is distance covered above 19.8 km/h.

## Accuracy

Measured on the 26 players with over ten minutes of tracking in Metrica sample game 2. The true values come from its 10 Hz camera tracking. Watches are simulated from that tracking at one position a second. Good signal means 2 m of slow drift and 0.3 m of jitter; poor signal means 5 m and 1 m.

| Average error per player | True average | Report, good / poor signal | Adding up positions, good / poor signal |
|---|---|---|---|
| Distance | 8,236 m | **55 m / 152 m** | 480 m / 3,974 m |
| High-speed running | 530 m | 86 m / 92 m | 82 m / 203 m |
| Sprints | 4.7 | 1.2 / 1.4 | 0.8 / 5.8 |
| Top speed | 36.3 km/h | 5.8 / 5.8 km/h | 5.5 / 4.8 km/h |

With good signal the gain is in distance only. With poor signal, distance, high-speed running and sprints all improve.

## Limits

- No real watch has been compared with camera tracking. The simulated error is the same kind the smoothing was tuned on, so real errors will differ.
- The smoothing was chosen on games 1 and 3. Game 2 was scored twice: the first run showed sprints counted about twice over, because one fast position counted as a full second. That was fixed and the smoothing was chosen again on games 1 and 3 before the second run.
- High-speed running reads about 16% low. Top speed is a rough guide.
- Watches that don't record every second miss short bursts. The page warns about them.
- Fewer than about eight players may not cover the whole pitch, which throws off positions but not distances.

## Reproduce

```bash
npx tsx scripts/eval-watch.ts tune   # games 1 and 3
npx tsx scripts/eval-watch.ts        # game 2, writes pipeline/touchline/results/watch.json
npx vitest run tests/watch.test.ts
npx playwright test watch
```
