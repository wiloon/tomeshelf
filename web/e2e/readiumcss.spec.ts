import path from "node:path";
import { expect, test } from "@playwright/test";
import { startServer } from "./server";

const asset = "/readiumcss/default.css";

test("the built reader serves scoped defaults that are inactive until explicitly loaded", async ({
  browser,
}) => {
  const server = await startServer();
  const context = await browser.newContext({ baseURL: server.url });
  try {
    const page = await context.newPage();
    const setup = await page.request.post("/api/setup", {
      data: { username: "reader", password: "reader password" },
    });
    expect(setup.status()).toBe(201);
    const response = await page.request.get(asset);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/css");
    expect(await response.text()).toContain("Readium CSS v.2.0.5");
    expect((await page.request.get("/readiumcss/LICENSE.txt")).ok()).toBe(true);
    await page.goto("/");
    await page
      .getByLabel("Import an EPUB")
      .setInputFiles(
        path.resolve(import.meta.dirname, "../../testdata/books/reader.epub"),
      );
    await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
    const article = page.locator("#tomeshelf-content");
    await expect(article).toContainText("Document One");
    const url = page.url();
    for (const layout of ["scroll", "pages"]) {
      const settings = await page.request.put("/api/settings", {
        data: {
          fontSize: 18,
          lineHeight: 1.6,
          width: 38,
          theme: "light",
          layout,
          font: "default",
          wheelTurnsPages: true,
          repeatedLines: 1,
        },
      });
      expect(settings.status()).toBe(204);
      await page.goto(url);
      await expect(article).toContainText("Document One");
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-layout",
        layout,
      );
      await expect(article).toHaveCSS("--RS__paraIndent", "");
      expect(
        await page.evaluate(() =>
          [...document.styleSheets].some((sheet) =>
            sheet.href?.includes("/readiumcss/"),
          ),
        ),
      ).toBe(false);
    }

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
    const before = await sampleOutside();
    const inside = page.locator("#readium-probe-inside");
    await expect(inside).toHaveCSS("text-transform", "none");
    // Insert into the existing same-origin app sheet before loading the defaults.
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
    await page.addStyleTag({ url: asset });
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
  } finally {
    await context.close();
    await server.stop();
  }
});
