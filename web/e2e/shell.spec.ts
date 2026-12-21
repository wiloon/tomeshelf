import { expect } from "@playwright/test";
import { openBook, test } from "./reader-book";

test("the binary serves the shell and reader brand with no CSP violation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.assign(window, { __cspViolations: violations });
    document.addEventListener("securitypolicyviolation", (event) => {
      violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  const cspConsoleErrors: string[] = [];
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) {
      cspConsoleErrors.push(message.text());
    }
  });

  await openBook(page);
  const response = await page.reload();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  expect(response?.headers()["content-security-policy"]).toContain(
    "script-src 'self'",
  );

  await expect(
    page.getByRole("heading", { level: 1, name: "Tomeshelf", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Tomeshelf");
  await expect(page.getByRole("main")).toBeAttached();

  const header = page.getByRole("banner");
  const brand = header
    .getByRole("heading", { name: "Tomeshelf" })
    .locator("img");
  await expect(brand).toBeVisible();
  await expect(brand).toHaveAttribute("alt", "");
  await brand.evaluate((img: HTMLImageElement) => img.decode());
  await expect(brand).toHaveCSS("width", "24px");
  await expect(brand).toHaveCSS("height", "24px");
  await expect(header).toHaveCSS("height", "48px");

  await page.setViewportSize({ width: 375, height: 812 });
  await header.locator("[aria-haspopup=menu]").click();
  await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
  await expect(header).toHaveCSS("height", "48px");
  await page.waitForLoadState("networkidle");

  const violations = await page.evaluate(
    () => (window as unknown as { __cspViolations: string[] }).__cspViolations,
  );
  expect(violations).toEqual([]);
  expect(cspConsoleErrors).toEqual([]);
});

test("the binary serves each declared favicon at its native size", async ({
  page,
}) => {
  await page.goto("/");
  const icons = await page.locator('link[rel="icon"]').evaluateAll((links) =>
    links.map((link) => {
      const icon = link as HTMLLinkElement;
      return { url: icon.href, sizes: icon.sizes.value, type: icon.type };
    }),
  );
  expect(icons.map((icon) => icon.sizes)).toEqual(
    expect.arrayContaining(["16x16", "32x32"]),
  );
  for (const icon of icons) {
    const response = await page.request.get(icon.url);
    expect(response.ok(), icon.url).toBe(true);
    expect(response.headers()["content-type"], icon.url).toMatch(/^image\//);
    expect(response.headers()["content-type"], icon.url).toContain(icon.type);
    const dimensions = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      return `${img.naturalWidth}x${img.naturalHeight}`;
    }, icon.url);
    expect(dimensions, icon.url).toBe(icon.sizes);
  }
});
