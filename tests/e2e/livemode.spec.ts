import { expect, test } from "@playwright/test";

const clock = async (page: import("@playwright/test").Page) => {
  const txt = await page.locator("div.font-display.text-2xl").first().innerText();
  const [m, s] = txt.split(":").map(Number);
  return m * 60 + s;
};

test("live mode streams, rewinds, analyses and answers grounded questions", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/livemode?t=600");
  await expect(page.getByText("SIMULATED LIVE")).toBeVisible({ timeout: 60000 });
  await expect.poll(() => clock(page), { timeout: 60000 }).toBeGreaterThan(601);
  const a = await clock(page);
  await page.waitForTimeout(3000);
  expect(await clock(page)).toBeGreaterThan(a); // the live clock advances

  // DVR: rewind 10 s, the live edge keeps moving
  await page.getByRole("button", { name: "−10 s" }).click();
  await expect(page.getByText(/behind · go live/)).toBeVisible();
  await page.getByRole("button", { name: /go live/ }).click();
  await expect(page.getByRole("button", { name: "LIVE", exact: true })).toBeVisible();

  const timeline = page.getByRole("slider", { name: "Replay position" });
  await page.getByRole("button", { name: /Pause/ }).click();
  await timeline.press("Home");
  await expect(timeline).toHaveAttribute("aria-valuenow", "600");
  await timeline.press("ArrowRight");
  await expect(timeline).toHaveAttribute("aria-valuenow", "605");
  await page.getByRole("button", { name: /go live|^LIVE$/ }).click();

  const pitch = page.getByTestId("live-pitch");
  const canvas = await pitch.locator("canvas").elementHandle();
  for (const tab of ["Tactical Lab", "Futures Arena", "Players", "Scorecard"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await expect(page.getByRole("complementary", { name: tab, exact: true })).toBeVisible();
    expect(await canvas?.evaluate((element) => element.isConnected)).toBe(true);
  }
  await expect(page.getByText("Trajectory forecasting · held-out match (metres)")).toBeVisible();

  await page.getByRole("button", { name: "AI Analyst", exact: true }).click();
  await page.getByRole("button", { name: "Who has covered the most distance?" }).click();
  await expect(page.getByText(/has covered the most ground/)).toBeVisible();
  await expect(page.getByText(/tool: player_stats\(distance\)/)).toBeVisible();
  const drawer = page.getByRole("complementary", { name: "AI Analyst" });
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Match information" })).toBeVisible();
  await expect(pitch).toBeVisible();
  expect(errors).toEqual([]);
});
