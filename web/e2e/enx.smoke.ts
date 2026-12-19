import { expect } from "@playwright/test";
import { reviewWords, test } from "./enx-fixture";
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
                lineHeight: Number.parseFloat(
                  getComputedStyle(block).lineHeight,
                ),
                top: rect.top,
                bottom: rect.bottom,
                hit: (() => {
                  const caret = document.caretRangeFromPoint(x, y);
                  return (
                    caret !== null &&
                    range.isPointInRange(
                      caret.startContainer,
                      caret.startOffset,
                    )
                  );
                })(),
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
      expect(
        words.every((word) => word.hit && reviewWords.includes(word.word)),
      ).toBe(true);
      await page.mouse.click(target.x, target.y);
      const overlay = page.locator("#enx-anchored-overlay");
      await expect(overlay).toContainText(
        `Fixture definition for ${target.word}`,
      );
      await expect
        .poll(async () => {
          const box = await overlay.boundingBox();
          const viewport = page.viewportSize();
          if (!box || !viewport) return false;
          const gap = Math.max(
            target.top - box.y - box.height,
            box.y - target.bottom,
          );
          return (
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= viewport.width + 1 &&
            box.y + box.height <= viewport.height + 1 &&
            target.x >= box.x - 1 &&
            target.x <= box.x + box.width + 1 &&
            Math.abs(
              gap - Math.max(target.lineHeight, target.bottom - target.top),
            ) <= 2
          );
        })
        .toBe(true);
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
    for (const [role, name, property, expected] of [
      ["radio", "Literata", "font-family", /Literata/],
      ["button", "Increase font size", "font-size", "21px"],
      ["button", "Increase line height", "line-height", "37.8px"],
      ["button", "Increase text width", "width", "544px"],
      ["radio", "Dark", "color", "oklch(0.923 0.003 48.717)"],
    ] as const) {
      await page.getByRole("button", { name: "Settings" }).click();
      const panel = page.getByRole("dialog", { name: "Reading settings" });
      const control = panel.getByRole(role, { name, exact: true });
      if (role === "radio") await control.check();
      else await control.click();
      await panel.getByRole("button", { name: "Close" }).click();
      await expect(article(page)).toHaveCSS(property, expected);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      });
      await lookup();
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

// #219: the pinned ENX intentionally delegates Tomeshelf resume to the reader.
for (const width of [375, 1280]) {
  test(`Tomeshelf restores its spread with real ENX at ${width}px`, async ({
    page,
    enx,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const id = await openBook(page);
    await saveSettings(page, { layout: "pages", width: 28 });
    await page.reload();
    await expect(article(page)).toContainText("Document One");
    const save = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith(`/books/${id}/position`) &&
        response.ok(),
    );
    await page
      .getByRole("navigation", { name: "Reading order" })
      .getByRole("button", { name: "Next" })
      .click();
    const locator = (await save).request().postDataJSON();
    const selector = locator.locations.cssSelector as string;
    await page.goto(`/books/${id}/read`);
    await expect(article(page)).toContainText("Document One");
    await expect
      .poll(() =>
        article(page).evaluate((el, selector) => {
          const box = el.getBoundingClientRect();
          return [...(el.querySelector(selector)?.getClientRects() ?? [])].some(
            (rect) => rect.right > box.left && rect.left < box.right,
          );
        }, selector),
      )
      .toBe(true);
    await enx.enable(page);
    await expect
      .poll(() =>
        page
          .locator("html")
          .getAttribute("data-enx-fixture-openreadingposition"),
      )
      .toMatch(/^[1-9]\d*$/);
    await expect(page.locator(".enx-reading-position-prompt")).toHaveCount(0);
    await expect
      .poll(() =>
        article(page).evaluate((el) => {
          const highlights = CSS.highlights as unknown as Map<
            string,
            Set<Range>
          >;
          return [...highlights]
            .filter(([name]) => name.startsWith("enx-hl-"))
            .flatMap(([, ranges]) => [...ranges])
            .some((range) => {
              const rect = range.getBoundingClientRect();
              return (
                el.contains(range.startContainer) &&
                el.contains(
                  window.document.elementFromPoint(
                    rect.x + rect.width / 2,
                    rect.y + rect.height / 2,
                  ),
                )
              );
            });
        }),
      )
      .toBe(true);
  });
}
