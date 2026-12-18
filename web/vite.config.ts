import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { readiumCSS } from "./readiumcss.ts";

export default defineConfig({
  plugins: [react(), tailwindcss(), readiumCSS()],
  define: {
    // The version in the reading pages' generator meta tag (ADR-0006).
    __TOMESHELF_VERSION__: JSON.stringify(
      process.env.TOMESHELF_VERSION || "dev",
    ),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/test-setup.ts"],
  },
});
