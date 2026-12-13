import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], testTimeout: 30000 },
  resolve: { alias: { "@": fileURLToPath(new URL("./", import.meta.url)) } },
});
