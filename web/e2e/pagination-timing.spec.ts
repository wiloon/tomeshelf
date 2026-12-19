// Throwaway #219: compare the same real reader navigation in both binaries.
import { article, openBook, saveSettings, test } from "./reader-book";
import { expect } from "@playwright/test";
for (const width of [375, 1280]) {
  test(`spread timing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openBook(page);
    await saveSettings(page, { layout: "pages", width: 28, fontSize: 20 });
    await page.reload();
    await expect(article(page)).toContainText("Document One");
    await page.evaluate(() => document.fonts.ready);
    const samples = await page.evaluate(async () => {
      const article =
        document.querySelector<HTMLElement>("#tomeshelf-content")!;
      // The keyboard is the same public entry point as the reader controls.
      const results = [];
      for (let i = 0; i < 20; i++) {
        const key = i % 2 === 0 ? "ArrowRight" : "ArrowLeft";
        const before = article.scrollLeft;
        const start = performance.now();
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        results.push({
          ms: performance.now() - start,
          moved: article.scrollLeft !== before,
        });
      }
      return results;
    });
    expect(samples.every((sample) => sample.moved)).toBe(true);
    const times = samples.map((s) => s.ms).sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        width,
        median: times[10],
        p95: times[18],
        max: times[19],
        samples: times,
      }),
    );
  });
}
