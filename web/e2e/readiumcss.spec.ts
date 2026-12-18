import { expect, type Locator } from "@playwright/test";
import { createServer } from "vite";
import {
  openBook,
  article as readerArticle,
  saveSettings,
  test,
} from "./reader-book";

const asset = "/readiumcss/default.css";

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
});
