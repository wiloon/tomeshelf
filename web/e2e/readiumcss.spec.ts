import { expect, type Locator } from "@playwright/test";
import { createServer } from "vite";
import {
  openBook,
  article as readerArticle,
  saveSettings,
  test,
} from "./reader-book";

const asset = "/readiumcss/default.css";
const normalizationBook = {
  file: "normalization.epub",
  title: "A Hand-Made Normalization Book",
};

async function expectTypography(article: Locator) {
  await expect(article.locator("p").last()).toHaveCSS("margin-bottom", "18px");
  await expect(article.locator("h1")).toHaveCSS("font-size", "25.6289px");
}

test("the development reader keeps upstream typography", async ({
  page,
  server,
}) => {
  await openBook(page);
  const pathname = new URL(page.url()).pathname;
  const dev = await createServer({
    server: { host: "127.0.0.1", port: 0, proxy: { "/api": server.url } },
  });
  try {
    await dev.listen();
    const url = dev.resolvedUrls?.local[0];
    if (!url) throw new Error("Missing development server URL");
    await page.goto(new URL(pathname, url).href);
    const article = readerArticle(page);
    await expect(article).toContainText("Document One");
    await expectTypography(article);
    await expect(article.locator("h1")).toHaveCSS("hyphens", "none");
  } finally {
    await dev.close();
  }
});

test("the built reader serves active scoped defaults", async ({ page }) => {
  await openBook(page);
  const response = await page.request.get(asset);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/css");
  expect(await response.text()).toContain("Readium CSS v.2.0.5");
  expect((await page.request.get("/readiumcss/LICENSE.txt")).ok()).toBe(true);
  const article = readerArticle(page);
  const url = page.url();
  for (const layout of ["scroll", "pages"] as const) {
    await saveSettings(page, { layout });
    await page.goto(url);
    await expect(article).toContainText("Document One");
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-layout",
      layout,
    );
    await expect(article).toHaveCSS("--RS__paraIndent", "1em");
    await expect(article.locator("p").last()).toHaveCSS("text-indent", "18px");
    await expectTypography(article);
  }

  await article.evaluate((el) => {
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = "Sample code";
    pre.append(code);
    el.append(pre);
  });
  await expect(article.locator("pre")).toHaveCSS("font-family", /monospace/);
  await expect(article.locator("pre code")).toHaveCSS(
    "font-family",
    /monospace/,
  );

  // Use elements with declarations that are otherwise absent from reader CSS.
  await page.evaluate(() => {
    for (const [parent, id] of [
      [document.getElementById("tomeshelf-content"), "readium-probe-inside"],
      [document.body, "readium-probe-outside"],
    ] as const) {
      const probe = document.createElement("h6");
      probe.id = id;
      probe.textContent = "Sample";
      parent?.append(probe);
    }
  });
  const sampleOutside = () =>
    page.getByRole("button", { name: "Settings" }).evaluate((button) =>
      [
        document.documentElement,
        document.body,
        button,
        document.getElementById("readium-probe-outside"),
      ].map((el) => {
        if (!el) throw new Error("Missing style probe");
        const style = getComputedStyle(el);
        return [
          style.fontSize,
          style.marginTop,
          style.textTransform,
          style.fontVariant,
          style.color,
          style.getPropertyValue("--RS__paraIndent"),
        ];
      }),
    );
  const enableDefaults = (enabled: boolean) =>
    page.evaluate(
      ({ asset, enabled }) => {
        const sheet = [...document.styleSheets].find((s) =>
          s.href?.endsWith(asset),
        );
        if (!sheet) throw new Error("Missing served stylesheet");
        sheet.disabled = !enabled;
      },
      { asset, enabled },
    );
  await enableDefaults(false);
  const before = await sampleOutside();
  const inside = page.locator("#readium-probe-inside");
  await expect(inside).toHaveCSS("text-transform", "none");
  // Insert into the existing same-origin app sheet while the defaults are disabled.
  await page.evaluate(() => {
    const app = [...document.styleSheets].find((sheet) =>
      sheet.href?.includes("/assets/"),
    );
    if (!app) throw new Error("Missing app stylesheet");
    app.insertRule(
      "h6:where(#readium-probe-inside) { font-variant: normal; }",
      app.cssRules.length,
    );
  });
  await enableDefaults(true);
  await expect(article).toHaveCSS("--RS__paraIndent", "1em");
  await expect(inside).toHaveCSS("text-transform", "lowercase");
  expect(await sampleOutside()).toEqual(before);
  await expect(inside).toHaveCSS("font-variant", "normal");
  // Important declarations in layers outrank unlayered important declarations.
  await page.evaluate((asset) => {
    const app = [...document.styleSheets].find((sheet) =>
      sheet.href?.includes("/assets/"),
    );
    if (!app) throw new Error("Missing app stylesheet");
    app.insertRule(
      "#readium-probe-inside { font-variant: normal !important; }",
      app.cssRules.length,
    );
    const sheet = [...document.styleSheets].find((sheet) =>
      sheet.href?.endsWith(asset),
    );
    if (!sheet) throw new Error("Missing served stylesheet");
    const layer = [...sheet.cssRules].find(
      (rule) => rule instanceof CSSLayerBlockRule,
    ) as CSSLayerBlockRule;
    // Every non-namespace rule belongs to the single layer and scope.
    const globalRules = [...sheet.cssRules].filter(
      (rule) => !(rule instanceof CSSNamespaceRule),
    );
    if (
      globalRules.length !== 1 ||
      layer.name !== "readiumcss" ||
      layer.cssRules.length !== 1
    )
      throw new Error("Unexpected global CSS rules");
    const scope = layer.cssRules[0] as CSSGroupingRule;
    if (
      !scope.cssText.startsWith("@scope (#tomeshelf-content) {") ||
      scope.cssRules.length !== 24 ||
      [...scope.cssRules].some((rule) => !(rule instanceof CSSStyleRule))
    )
      throw new Error("Unexpected scoped CSS rules");
    scope.insertRule("h6 { font-variant: small-caps !important; }");
  }, asset);
  await expect(inside).toHaveCSS("font-variant", "small-caps");
  expect(await sampleOutside()).toEqual(before);
  await expect(inside).toHaveCSS("hyphens", "none");
  await expect(page.locator("#readium-probe-outside")).toHaveCSS(
    "hyphens",
    "manual",
  );
  await expect(page.locator("#readium-probe-outside")).toHaveCSS(
    "break-inside",
    "auto",
  );
});

for (const layout of ["scroll", "pages"] as const) {
  test.describe(`normalization in ${layout}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 });
      await openBook(page, normalizationBook);
      await saveSettings(page, { layout });
      await page.reload();
      await expect(readerArticle(page)).toContainText("Document One");
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-layout",
        layout,
      );
    });

    test("preformatted text fits the layout's overflow policy", async ({
      page,
    }) => {
      const pre = readerArticle(page).locator("pre");
      await expect(pre).toHaveCSS(
        "white-space",
        layout === "scroll" ? "pre-wrap" : "pre",
      );
      expect(await pre.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        layout === "scroll",
      );
      if (layout === "scroll") {
        expect(
          await pre.evaluate((el) => el.getClientRects()[0].height),
        ).toBeGreaterThan(60);
      }
    });

    test("explicit German text retains language and uses a hyphenation character", async ({
      page,
    }) => {
      const german = readerArticle(page).locator("p[lang]");
      await expect(german).toHaveAttribute("lang", "de");
      await expect(german).toHaveCSS("hyphenate-character", '"-"');
      await expect(german).toContainText("Donaudampf");
      expect(
        await german.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }),
      ).toBeGreaterThan(1);
    });

    test("headings suppress discretionary hyphens", async ({ page }) => {
      const article = readerArticle(page);
      const heading = article.locator("h2");
      await expect(heading).toHaveCSS("hyphens", "none");
    });

    test("headings stay together and local semantics remain effective", async ({
      page,
    }) => {
      const article = readerArticle(page);
      const heading = article.locator("h2");
      await expect(heading).toHaveCSS("break-inside", "avoid");
      expect(await heading.evaluate((el) => el.getClientRects().length)).toBe(
        1,
      );
      await expect(article.locator("img")).toHaveCSS("max-width", "100%");
      await expect(article.locator("table")).toHaveCSS("overflow-x", "auto");
      for (const selector of ["img", "table"]) {
        expect(
          await article
            .locator(selector)
            .evaluate(
              (el) =>
                el.getBoundingClientRect().width <=
                (el.closest("article")?.clientWidth ?? 0) + 1,
            ),
        ).toBe(true);
      }
      await expect(article.locator('[epub\\:type="z3998:poem"] p')).toHaveCSS(
        "text-indent",
        "0px",
      );
      expect(
        await article
          .locator("[data-tomeshelf-block]")
          .evaluateAll((els) =>
            els.map((el) => el.getAttribute("data-tomeshelf-block")),
          ),
      ).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    });
  });
}

test("normalized pages preserve text and restore the spread start", async ({
  page,
}) => {
  // Keep the fixture’s spread start within a numbered block with the reader controls.
  await page.setViewportSize({ width: 375, height: 844 });
  const id = await openBook(page, normalizationBook);
  const article = readerArticle(page);
  const text = await article.textContent();
  const marker = article.locator("[data-tomeshelf-page-start]");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/books/${id}/position`),
  );
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  expect((await saved).status()).toBe(204);
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveText("");
  expect(await marker.getAttribute("data-tomeshelf-block")).toBeNull();
  const offset = () =>
    article.evaluate((el) => {
      const marker = el.querySelector("[data-tomeshelf-page-start]");
      if (!marker) return -1;
      const range = document.createRange();
      range.selectNodeContents(el);
      range.setEndBefore(marker);
      return range.toString().length;
    });
  const start = await offset();
  expect(start).toBeGreaterThan(0);
  expect(await article.textContent()).toBe(text);
  expect(
    await article.locator("pre").evaluate((pre) => {
      const articleBox = pre.closest("article")?.getBoundingClientRect();
      if (!articleBox) throw new Error("Missing article");
      const clip = pre.getBoundingClientRect();
      const node = pre.firstChild as Text;
      const range = document.createRange();
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect();
        if (
          box.left >= clip.right &&
          box.left >= articleBox.left &&
          box.right <= articleBox.right &&
          box.top >= articleBox.top &&
          box.bottom <= articleBox.bottom &&
          /\S/.test(node.data[i])
        )
          return true;
      }
      return false;
    }),
  ).toBe(true);
  const response = await page.request.get(`/api/books/${id}/position`);
  expect(response.status()).toBe(200);
  const locator = await response.json();
  const anchor = start + (text?.slice(start).search(/\S/) ?? 0);
  expect(locator.text.highlight).toBe(text?.slice(anchor, anchor + 64));
  const block = await marker.evaluate((el) => {
    const block = el.closest("[data-tomeshelf-block]") ?? el.nextElementSibling;
    if (!block) throw new Error("Missing spread start block");
    const range = document.createRange();
    range.selectNodeContents(block);
    if (block.contains(el)) range.setEndBefore(el);
    else range.collapse(true);
    return {
      selector: `[data-tomeshelf-block="${block.getAttribute("data-tomeshelf-block")}"]`,
      offset:
        range.toString().length +
        (block.textContent?.slice(range.toString().length).search(/\S/) ?? 0),
    };
  });
  expect(locator.locations.cssSelector).toBe(block.selector);
  expect(locator.locations.characterOffset).toBe(block.offset);
  await page.goto(`/books/${id}/read`);
  await expect(article).toContainText("Document One");
  await expect.poll(offset).toBe(start);
  expect(await article.textContent()).toBe(text);
});

test("a visible scrolling pre supplies the saved spread anchor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const id = await openBook(page, normalizationBook);
  const article = readerArticle(page);
  const pre = article.locator("pre");
  await article.evaluate((el) => {
    const link = document.createElement("a");
    link.href = "#source";
    link.textContent = "Jump to source";
    el.querySelector("p")?.append(link);
  });
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith(`/books/${id}/position`),
  );
  await article.getByRole("link", { name: "Jump to source" }).click();
  await page.getByRole("button", { name: "Continue reading here" }).click();
  expect((await saved).status()).toBe(204);
  expect(await pre.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  const response = await page.request.get(`/api/books/${id}/position`);
  expect(response.status()).toBe(200);
  const locator = await response.json();
  expect(locator.text.highlight).toBe((await pre.textContent())?.slice(0, 64));
  // The enclosing list item is the numbered block in the DOM contract.
  expect(locator.locations.cssSelector).toBe('[data-tomeshelf-block="3"]');
  expect(locator.locations.characterOffset).toBe(0);
});
