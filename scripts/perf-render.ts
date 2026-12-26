import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-angle=d3d11", "--enable-webgl"],
  });
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    reducedMotion: "reduce",
  });
  await page.goto(process.env.GAMEPLAN_BASE_URL || "http://localhost:3123");
  await page.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
  const gpu = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "unavailable";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
  });
  console.log("WebGL renderer:", gpu);
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.locator(".decision-twin canvas").waitFor({ timeout: 20000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: "artifacts/decision/05-3d.png" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Warm the replay asset and shader pipeline before sampling active playback.
  const replay = page.getByRole("button", { name: "Replay", exact: false });
  const skip = page.getByRole("button", { name: "Skip to decision" });
  const ready = page.getByRole("heading", { name: "Who gets the ball?" });
  await replay.click();
  await skip.waitFor();
  await ready.waitFor();
  const runs: number[][] = [];
  for (let run = 0; run < 3; run++) {
    await replay.click();
    await skip.waitFor();
    const intervals = await page.evaluate<number[]>(
      "new Promise(resolve=>{const times=[];let last;function tick(t){if(last!==undefined)times.push(t-last);last=t;if(times.length<180)requestAnimationFrame(tick);else resolve(times);}requestAnimationFrame(tick);})",
    );
    runs.push(intervals);
    await ready.waitFor();
  }
  function summarize(samples: number[]) {
    const sorted = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = (sorted[middle] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2;
    return { medianFps: 1000 / median, p95Ms: sorted[Math.ceil(sorted.length * .95) - 1] };
  }
  const data = { ...summarize(runs.flat()), runs: runs.map(summarize), frames: runs.flat().length };
  console.log(JSON.stringify(data));
  writeFileSync(
    "artifacts/decision/render-performance.json",
    JSON.stringify(
      { gpu, viewport: [1920, 1080], ...data },
      null,
      2,
    ),
  );
  await browser.close();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
