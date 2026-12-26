import { chromium } from "playwright";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
const baseURL = process.env.GAMEPLAN_BASE_URL || "http://localhost:3123";
const out = "artifacts/decision";
mkdirSync(out, { recursive: true });
async function main() {
  const browser = await chromium.launch({ headless: true, args: process.platform === "win32" ? ["--use-angle=d3d11", "--enable-webgl"] : [] });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    recordVideo: { dir: out, size: { width: 1440, height: 900 } },
  });
  const page = await context.newPage();
  await page.goto(baseURL);
  const skip = page.getByRole("button", { name: "Skip to decision" });
  await skip.waitFor();
  await skip.click();
  await page.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
  await page.screenshot({ path: out + "/01-decision.png" });
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.locator(".decision-twin canvas").waitFor();
  await page.waitForTimeout(4500);
  await page.screenshot({ path: out + "/05-3d.png" });
  await page.getByRole("button", { name: "Tactical", exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "Pass to #10", exact: true }).click();
  await page.getByRole("heading", { name: "Goal", exact: true }).waitFor();
  await page
    .locator(".decision-metrics div")
    .filter({ hasText: "Simulated retention" })
    .locator("strong")
    .waitFor();
  await page.getByRole("button", { name: "Compare passing lanes" }).click();
  await page.waitForTimeout(1400);
  await page.screenshot({ path: out + "/02-goal.png", fullPage: true });
  await page.getByRole("button", { name: "Move the defence" }).click();
  await page.getByRole("slider").fill("2");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out + "/03-offside.png", fullPage: true });
  await page.getByRole("slider").fill("-2");
  await page.waitForTimeout(1600);
  await page.getByRole("button", { name: "Reset shape" }).click();
  await page.waitForTimeout(1000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("link", { name: "Next play" }).click();
  await page.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Pass to #24", exact: true }).click();
  await page.getByRole("heading", { name: "Goal", exact: true }).waitFor();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: out + "/04-cutback.png", fullPage: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("link", { name: "Next play" }).click();
  await page.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Pass to #10", exact: true }).click();
  await page
    .getByRole("heading", { name: "Shot saved", exact: true })
    .waitFor();
  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: "Move the defence" }).click();
  await page.getByRole("slider").fill("3");
  await page.waitForTimeout(3000);
  await page.goto(baseURL + "/livemode?t=486");
  await page.getByText("SIMULATED LIVE").waitFor();
  await page.getByRole("button", { name: "Tactical Lab", exact: true }).click();
  await page.getByRole("complementary", { name: "Tactical Lab" }).waitFor();
  await page.waitForTimeout(3200);
  await page.screenshot({ path: out + "/06-live-analysis.png" });
  const video = page.video();
  await context.close();
  if (video) {
    await video.saveAs(out + "/decision-demo.webm");
    unlinkSync(await video.path());
  }
  const responsive = await browser.newContext({ reducedMotion: "reduce" });
  const mobile = await responsive.newPage();
  const captures = [];
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1366, 768],
    [1024, 768],
    [390, 844],
    [360, 800],
  ]) {
    await mobile.setViewportSize({ width, height });
    await mobile.goto(baseURL);
    await mobile.getByRole("heading", { name: "Who gets the ball?" }).waitFor();
    await mobile.screenshot({
      path: out + `/viewport-${width}x${height}.png`,
      fullPage: true,
    });
    const scrollWidth = await mobile.evaluate(
      () => document.documentElement.scrollWidth,
    );
    captures.push({ width, height, scrollWidth });
  }
  writeFileSync(out + "/responsive.json", JSON.stringify(captures, null, 2));
  await browser.close();
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
