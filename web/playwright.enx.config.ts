import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "enx.smoke.ts",
  workers: 1,
  use: { trace: "retain-on-failure" },
});
