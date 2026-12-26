import { expect, test } from "@playwright/test";

test("scout directory filters teams and opens a dossier", async ({ page }) => {
  await page.goto("/teams");
  const search = page.getByRole("searchbox", { name: "Team", exact: true });
  await search.fill("no-such-team");
  await expect(page.getByText("0 teams", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await search.fill("Barcelona");
  await expect(page.getByText("1 team", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: /Barcelona/ }).click();
  await expect(page.getByRole("heading", { name: "Barcelona", exact: true, level: 1 })).toBeVisible();
});
