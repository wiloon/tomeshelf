import { expect } from "@playwright/test";
import { test } from "./enx-fixture";
import { article, openBook, saveSettings } from "./reader-book";

test("the network guard blocks an unexpected worker request", async ({
  enx,
}) => {
  const attempts = [
    "http://unexpected.invalid/probe",
    "https://rational-deer-4450.clerk.accounts.dev/unexpected",
  ];
  for (const url of attempts) {
    const failure = await enx.worker.evaluate(async (url) => {
      try {
        await fetch(url);
        return false;
      } catch {
        return true;
      }
    }, url);
    expect(failure).toBe(true);
  }
  expect([...new Set(enx.unexpected.splice(0))]).toEqual([
    attempts[0],
    "CONNECT rational-deer-4450.clerk.accounts.dev:443",
  ]);
});

for (const layout of ["scroll", "pages"] as const) {
  test(`ENX underlines and looks up words in ${layout}`, async ({
    page,
    enx,
  }) => {
    await openBook(page);
    await saveSettings(page, {
      layout,
      fontSize: 20,
      lineHeight: 1.7,
      width: 32,
    });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-layout",
      layout,
    );
    await expect(article(page)).toContainText("Document One");
    await enx.enable(page);
    const visible = async () =>
      page.evaluate(() => {
        const article = document.querySelector("article#tomeshelf-content");
        if (
          !article ||
          article.getRootNode() !== document ||
          window !== window.top
        )
          throw new Error("Book text is outside the main article");
        const registry = CSS.highlights as unknown as Map<string, Set<Range>>;
        return [...registry]
          .filter(([name]) => name.startsWith("enx-hl-"))
          .flatMap(([, ranges]) => [...ranges])
          .flatMap((range) => {
            if (!article.contains(range.startContainer)) return [];
            const rect = range.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            if (
              !rect.width ||
              !rect.height ||
              !article.contains(document.elementFromPoint(x, y))
            )
              return [];
            const block = range.startContainer.parentElement?.closest(
              "[data-tomeshelf-block]",
            );
            if (!block) return [];
            const prefix = document.createRange();
            prefix.selectNodeContents(block);
            prefix.setEnd(range.startContainer, range.startOffset);
            return [
              {
                word: range.toString().toLowerCase(),
                key: `${block.getAttribute("data-tomeshelf-block")}:${prefix.toString().length}`,
                x,
                y,
              },
            ];
          });
      });
    const lookup = async (excluded: string[] = []) => {
      await expect
        .poll(async () =>
          (await visible()).some((w) => !excluded.includes(w.key)),
        )
        .toBe(true);
      const words = await visible();
      const target = words.find((w) => !excluded.includes(w.key));
      if (!target) throw new Error("No newly visible review word");
      await page.mouse.click(target.x, target.y);
      await expect(page.locator("#enx-anchored-overlay")).toContainText(
        `Fixture definition for ${target.word}`,
      );
      await page.keyboard.press("Escape");
      await expect(page.locator("#enx-anchored-overlay")).toHaveCount(0);
      return words.map((w) => w.key);
    };
    const first = await lookup();
    if (layout === "pages") {
      await page
        .getByRole("navigation", { name: "Reading order" })
        .getByRole("button", { name: "Next" })
        .click();
      await lookup(first);
    }
    for (const type of [
      "learningAccess",
      "getPreferences",
      "getReviewWords",
      "getOneWord",
      "recordWordLookup",
      "recordPageWordLookup",
      "prefetchDefinitions",
      "shouldAutoEnable",
    ]) {
      await expect
        .poll(() =>
          page
            .locator("html")
            .getAttribute(`data-enx-fixture-${type.toLowerCase()}`),
        )
        .toMatch(/^[1-9]\d*$/);
    }
  });
}
