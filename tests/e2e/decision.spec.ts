import { expect, test } from "@playwright/test";
test("selects the risky cross, reveals the actual goal and moves the defence", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Skip to decision" }).click();
  await page.getByRole("button", { name: "Pass to #10", exact: true }).click();
  await page.getByRole("button", { name: "Reveal outcome" }).click();
  await expect(page.getByRole("heading", { name: "Goal", exact: true })).toBeVisible();
  await expect(page.getByText("15%", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Simulated retention")).toBeVisible();
  await expect(page.locator(".decision-metrics div").filter({hasText:"Simulated retention"}).locator("strong")).toHaveText(/\d+%/, { timeout: 15000 });
  await page.getByRole("button", { name: "Compare passing lanes" }).click();
  await expect(page.getByRole("button", { name: "Show recorded outcome" })).toBeVisible();
  await page.getByRole("button", { name: "Show recorded outcome" }).click();
  await page.getByRole("button", { name: "Move the defence" }).click();
  await page.getByRole("slider").fill("2");
  await expect(page.getByText("Offside", { exact: true }).first()).toBeVisible();
  const target = page.getByRole("button", { name:"Pass to #10", exact:true });
  const pos = await target.boundingBox();
  if(!pos) throw new Error("Missing receiver marker");
  await page.mouse.move(pos.x+pos.width/2,pos.y+pos.height/2);
  await page.mouse.down();
  await page.mouse.move(pos.x+pos.width/2-25,pos.y+pos.height/2+20,{steps:5});
  await page.mouse.up();
  await expect(page.getByRole("button",{name:"Undo move"})).toBeEnabled();
  await page.getByRole("button",{name:"Undo move"}).click();
  await page.getByRole("link", { name: "Next play" }).click();
  await expect(page.getByRole("heading", { name: "The cutback" })).toBeVisible({ timeout: 30000 });
  expect(errors).toEqual([]);
});
test("mobile layout and all replay routes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ["across-the-box", "cutback", "through-the-middle", "crowded-box", "between-the-lines", "byline"]) {
    await page.goto("/play/" + id);
    await expect(page.getByRole("heading", { name: "Who gets the ball?" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if(id==="across-the-box"){await page.getByRole("button",{name:"Pass to #10",exact:true}).click();await expect(page.getByRole("heading",{name:"Goal",exact:true})).toBeVisible({timeout:30000});}
  }
});

test("all six recorded decisions reach their annotated outcomes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { scenarios } = await import("../../lib/decision/scenarios");
  for (const scenario of scenarios) {
    await page.goto("/play/" + scenario.id);
    await page.getByRole("button", { name: "Pass to #" + scenario.actual.slice(1), exact: true }).click();
    await expect(page.getByRole("heading", { name: scenario.outcome, exact: true })).toBeVisible();
    await expect(page.locator(".decision-panel")).toHaveAttribute("data-simulation-ms", /^\d/, { timeout: 15000 });
  }
  await expect(page.getByRole("heading", { name: "Your six decisions" })).toBeVisible();
});
