import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120000,
  use: { baseURL: "http://localhost:3123", launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] } },
  webServer: { command: process.env.GAMEPLAN_PRODUCTION === "1" ? "npx next start -p 3123" : "npx next dev -p 3123", url: "http://localhost:3123/livemode", reuseExistingServer: true, timeout: 180000 },
});
