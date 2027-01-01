import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const example = JSON.parse(readFileSync("public/data/watch-example.json", "utf8"));
const gpx = (f: { t: number[]; lat: number[]; lon: number[] }) => {
  let [t, lat, lon] = [example.start, 0, 0];
  const points = f.t.map((d, i) => {
    [t, lat, lon] = [t + d, lat + f.lat[i], lon + f.lon[i]];
    return `<trkpt lat="${lat / 1e6}" lon="${lon / 1e6}"><time>${new Date(t * 1000).toISOString()}</time></trkpt>`;
  });
  return `<?xml version="1.0"?><gpx><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`;
};

test("shows the example, sorts it and saves it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/watch");
  await expect(page.getByRole("button", { name: "Choose files" })).toBeEnabled({ timeout: 30000 });
  await page.getByRole("button", { name: "Try an example" }).click();
  const rows = page.getByTestId("players").locator("tbody tr");
  await expect(rows).toHaveCount(14, { timeout: 30000 });
  await expect(rows.first()).toContainText("Player 5");
  await page.getByRole("button", { name: "Sprints" }).click();
  await expect(page.getByRole("columnheader", { name: "Sprints" })).toHaveAttribute("aria-sort", "descending");
  await page.getByRole("button", { name: "Player 9", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Where Player 9 played" })).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
  expect(readFileSync(await file.path(), "utf8").trim().split("\r\n")).toHaveLength(15);
  if (process.env.SHOTS) {
    await page.screenshot({ path: `${process.env.SHOTS}/watch.png`, fullPage: true });
    await page.emulateMedia({ media: "print" });
    await page.screenshot({ path: `${process.env.SHOTS}/watch-print.png`, fullPage: true });
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.screenshot({ path: `${process.env.SHOTS}/watch-phone.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("reads uploaded files, guesses the times and never sends them anywhere", async ({ page }) => {
  await page.goto("/watch");
  await expect(page.getByRole("button", { name: "Choose files" })).toBeEnabled({ timeout: 30000 });
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() !== "GET" && !r.url().includes("__next")) sent.push(r.url()); });
  await page.getByLabel("Watch files").setInputFiles([
    ...example.files.slice(0, 10).map((f: { name: string; t: number[]; lat: number[]; lon: number[] }) => ({ name: `${f.name.replace(" ", "_")}.gpx`, mimeType: "application/gpx+xml", buffer: Buffer.from(gpx(f)) })),
    { name: "notes.csv", mimeType: "text/csv", buffer: Buffer.from("hello") },
    { name: "run.fit", mimeType: "application/octet-stream", buffer: Buffer.from("x") },
  ]);
  const rows = page.getByTestId("players").locator("tbody tr");
  await expect(rows).toHaveCount(10, { timeout: 30000 });
  await expect(page.getByText(/notes\.csv has less than a minute/)).toBeVisible();
  await expect(page.getByText(/run\.fit is a FIT file/)).toBeVisible();
  await expect(page.getByLabel("Second half starts")).toBeVisible();
  const row = rows.filter({ hasText: "Player 2" });
  await page.getByLabel("Player 2 went off, minute").fill("30");
  await expect(row.locator("td").first()).toHaveText("30");
  await page.getByLabel("Full time").fill("00:00:00");
  await expect(page.locator(".watch-note[role=alert]")).toBeVisible();
  expect(sent).toEqual([]);
});
