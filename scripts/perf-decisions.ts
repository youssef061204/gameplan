import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";
const baseURL = process.env.GAMEPLAN_BASE_URL || "http://localhost:3123";
async function run() {
  const browser = await chromium.launch({ headless: true });
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const metrics = { lcp: 0, cls: 0 };
      Object.assign(window, { decisionMetrics: metrics });
      new PerformanceObserver((l) => {
        for (const entry of l.getEntries()) metrics.lcp = entry.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((l) => {
        for (const entry of l.getEntries()) {
          const shift = entry as PerformanceEntry & {
            hadRecentInput: boolean;
            value: number;
          };
          if (!shift.hadRecentInput) metrics.cls += shift.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto(baseURL);
    await page.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
    await page.waitForTimeout(150);
    const loading = await page.evaluate(() => {
      const nav = performance.getEntriesByType(
        "navigation",
      )[0] as PerformanceNavigationTiming;
      return {
        ...(
          window as unknown as { decisionMetrics: { lcp: number; cls: number } }
        ).decisionMetrics,
        firstDecisionMs: performance.now(),
        transferBytes:
          nav.transferSize +
          performance
            .getEntriesByType("resource")
            .reduce(
              (sum, r) => sum + (r as PerformanceResourceTiming).transferSize,
              0,
            ),
      };
    });
    await page.evaluate(() => {
      const panel = document.querySelector(".decision-panel");
      if (!panel) throw new Error("Decision panel is missing");
      document.addEventListener("click", () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (!panel.querySelector('[role="status"]')) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => {
            document.documentElement.dataset.decisionFeedbackMs = String(performance.now() - start);
          }));
        });
        observer.observe(panel, { childList: true, subtree: true });
      }, { once: true, capture: true });
    });
    const start = Date.now();
    await page
      .getByRole("button", { name: "Pass to #10", exact: true })
      .click();
    await page
      .locator(".decision-metrics div")
      .filter({ hasText: "Simulated retention" })
      .locator("strong")
      .getByText(/\d+%/)
      .waitFor();
    runs.push({
      ...loading,
      selectionToResultMs: Date.now() - start,
      selectionFeedbackMs: await page.evaluate(() => Number(document.documentElement.dataset.decisionFeedbackMs) || null),
      simulationComputeMs: Number(
        await page
          .locator(".decision-panel")
          .getAttribute("data-simulation-ms"),
      ),
    });
    await context.close();
  }
  await browser.close();
  const out = {
    environment: {
      platform: platform(),
      release: release(),
      cpu: cpus()[0].model,
      browser: "headless Chromium",
      network: "local production server",
      reducedMotion: true,
    },
    runs,
  };
  mkdirSync("artifacts/decision", { recursive: true });
  writeFileSync(
    "artifacts/decision/performance.json",
    JSON.stringify(out, null, 2),
  );
  console.log(JSON.stringify(out, null, 2));
}
run().catch((e) => {
  console.error(e);
  process.exit(1);
});
