import path from "node:path";
import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { startServer, type TestServer } from "./server";
import { importBooks } from "./shots";

// Each attempt gets its own server, so the library starts empty.
const test = base.extend<{ server: TestServer }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured first argument.
  server: async ({}, use) => {
    const server = await startServer();
    await use(server);
    await server.stop();
  },
  baseURL: async ({ server }, use) => use(server.url),
  storageState: { cookies: [], origins: [] },
});

const books = path.resolve(import.meta.dirname, "../../testdata/books");
const title = "The Time Machine";
const secondBook =
  "robert-louis-stevenson_the-strange-case-of-dr-jekyll-and-mr-hyde.epub";

function entry(page: Page): Locator {
  return page
    .getByRole("list", { name: "All books" })
    .getByRole("listitem")
    .filter({ hasText: title });
}

test.use({ viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.request.post("/api/setup", {
    data: { username: "reader", password: "menu password" },
  });
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "h-g-wells_the-time-machine.epub"));
  await expect(entry(page)).toHaveCount(1);
  await page.mouse.move(1200, 0);
});

function menuButton(page: Page) {
  return entry(page).getByRole("button", { name: `More actions for ${title}` });
}

async function expectMenuFitsLabels(menu: Locator) {
  const { rows, innerWidth } = await menu.evaluate((popup) => {
    const rows = Array.from(
      popup.querySelectorAll("[role=menuitem]"),
      (row) => {
        const label = document.createRange();
        label.selectNodeContents(row);
        const style = getComputedStyle(row);
        return {
          lines: label.getClientRects().length,
          paddedWidth:
            label.getBoundingClientRect().width +
            parseFloat(style.paddingLeft) +
            parseFloat(style.paddingRight),
        };
      },
    );
    const style = getComputedStyle(popup);
    const innerWidth =
      popup.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    return { rows, innerWidth };
  });
  for (const row of rows) expect(row.lines).toBe(1);
  expect(
    Math.abs(innerWidth - Math.max(...rows.map((row) => row.paddedWidth))),
  ).toBeLessThan(1);
}

async function expectNormalMembershipEmphasis(menu: Locator, name: string) {
  const row = menu.getByRole("menuitem", { name });
  const textColor = await menu.evaluate(
    (popup) => getComputedStyle(popup).color,
  );
  await expect(row).toHaveCSS("color", textColor);
  await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
}

for (const route of ["My Bookshelf", "Library"]) {
  test.describe(route, () => {
    async function visitRoute(page: Page) {
      if (route === "Library") {
        await page.getByRole("link", { name: route, exact: true }).click();
      }
    }

    test("fits labels on one line and sizes to the widest action at desktop width", async ({
      page,
    }) => {
      await visitRoute(page);
      await menuButton(page).click();
      await expectMenuFitsLabels(page.getByRole("menu"));
    });

    test("gives removing a membership normal menu emphasis", async ({
      page,
    }) => {
      await visitRoute(page);
      await menuButton(page).click();
      await expectNormalMembershipEmphasis(
        page.getByRole("menu"),
        "Remove from My Bookshelf",
      );
    });

    if (route === "Library") {
      test("an administrator sees neutral Add and destructive Remove from Library", async ({
        page,
      }) => {
        await visitRoute(page);
        const menu = page.getByRole("menu");
        await menuButton(page).click();
        const destructive = menu.getByRole("menuitem", {
          name: "Remove from Library",
        });
        const dangerBackground = await destructive.evaluate(
          (row) => getComputedStyle(row).backgroundColor,
        );
        await expect(destructive).toHaveCSS("color", "rgb(255, 255, 255)");

        await menu
          .getByRole("menuitem", { name: "Remove from My Bookshelf" })
          .click();
        const confirm = page
          .getByRole("dialog", { name: "Remove from My Bookshelf" })
          .getByRole("button", { name: "Remove", exact: true });
        await expect(confirm).toHaveCSS("background-color", dangerBackground);
        await confirm.click();
        await expect(page.getByRole("status")).toHaveText(
          `Removed ${title} from My Bookshelf.`,
        );

        await menuButton(page).click();
        await expectNormalMembershipEmphasis(menu, "Add to My Bookshelf");
      });
    }

    test("shows an inset focus outline for keyboard opening only", async ({
      page,
    }) => {
      await visitRoute(page);
      const trigger = menuButton(page);
      const menu = page.getByRole("menu");
      const firstItem = menu.getByRole("menuitem").first();

      await trigger.click();
      await expect(firstItem).toBeFocused();
      await expect(firstItem).toHaveCSS("outline-style", "none");

      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(firstItem).toBeFocused();
      await expect(firstItem).toHaveCSS("outline-style", "solid");
      await expect(firstItem).toHaveCSS("outline-width", "2px");
      expect(
        parseFloat(
          await firstItem.evaluate(
            (row) => getComputedStyle(row).outlineOffset,
          ),
        ),
      ).toBeLessThan(0);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    });

    test("keeps menus on screen at both phone edges", async ({ page }) => {
      await importBooks(page, secondBook);
      await page.setViewportSize({ width: 390, height: 844 });
      await visitRoute(page);
      const triggers = page.getByRole("button", { name: /^More actions for / });
      await expect(triggers).toHaveCount(2);
      const menu = page.getByRole("menu");

      for (const trigger of await triggers.all()) {
        await trigger.click();
        await expectMenuFitsLabels(menu);
        expect(
          await menu.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            return (
              bounds.left >= 0 &&
              bounds.right <= document.documentElement.clientWidth &&
              bounds.top >= 0 &&
              bounds.bottom <= window.innerHeight
            );
          }),
        ).toBe(true);
        await page.keyboard.press("Escape");
      }
    });
  });
}

test("card actions appear on hover without Delete at rest", async ({
  page,
}) => {
  await expect(
    entry(page).getByText("Remove from My Bookshelf", { exact: true }),
  ).toBeHidden();
  await expect(menuButton(page)).toHaveCount(1);
  await expect(menuButton(page)).toHaveCSS("opacity", "0");
  await entry(page).hover();
  await expect(menuButton(page)).toHaveCSS("opacity", "1");
});

async function tabToBook(page: Page) {
  const link = entry(page).getByRole("link").first();
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    if (await link.evaluate((el) => el === document.activeElement)) return link;
  }
  throw new Error("Book link was not reachable by Tab");
}

test("keyboard focus reveals actions and outlines the book in the accent colour", async ({
  page,
}) => {
  const link = await tabToBook(page);
  await expect(menuButton(page)).toHaveCSS("opacity", "1");
  const outline = await link.evaluate((el) => {
    const style = getComputedStyle(el);
    const probe = document.createElement("span");
    probe.style.color = "var(--action-accent)";
    el.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { style: style.outlineStyle, color: style.outlineColor, accent };
  });
  expect(outline.style).not.toBe("none");
  expect(outline.color).toBe(outline.accent);
  await page.keyboard.press("Tab");
  await expect(
    entry(page).getByRole("link", { name: "Resume", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menuButton(page)).toBeFocused();
  await expect(menuButton(page)).toHaveCSS("opacity", "1");
});

test("hover raises the cover", async ({ page }) => {
  const cover = entry(page).getByRole("link").first().locator("div").first();
  const elevation = () =>
    cover.evaluate((el) => {
      const style = getComputedStyle(el);
      return `${style.boxShadow} ${style.transform}`;
    });
  const rest = await elevation();
  await entry(page).hover();
  await expect.poll(elevation).not.toBe(rest);
});

for (const dismissal of ["Escape", "outside click"]) {
  test(`${dismissal} dismisses the menu and restores its trigger`, async ({
    page,
  }) => {
    await entry(page).hover();
    await menuButton(page).click();
    await expect(
      page.getByRole("menuitem", { name: "Remove from My Bookshelf" }),
    ).toBeFocused();
    if (dismissal === "Escape") {
      await page.keyboard.press("Escape");
    } else {
      await page
        .getByRole("heading", { name: "My Bookshelf", exact: true })
        .click();
    }
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(menuButton(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
  });
}

test("opening another card's menu leaves focus in that menu", async ({
  page,
}) => {
  await importBooks(page, secondBook);
  const items = page
    .getByRole("list", { name: "All books" })
    .getByRole("listitem");
  await expect(items).toHaveCount(2);
  const triggers = page.getByRole("button", { name: /^More actions for / });
  await triggers.nth(0).click();
  await expect(page.getByRole("menu")).toHaveCount(1);
  await triggers.nth(1).click();
  await expect(page.getByRole("menu")).toHaveCount(1);
  await expect(
    page.getByRole("menuitem", { name: "Remove from My Bookshelf" }),
  ).toBeFocused();
  await expect(triggers.nth(0)).toHaveAttribute("aria-expanded", "false");
  await expect(triggers.nth(1)).toHaveAttribute("aria-expanded", "true");
});

test.describe("touch-only device", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("actions stay visible and tapping Delete asks for confirmation", async ({
    page,
  }) => {
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(
      true,
    );
    await expect(menuButton(page)).toHaveCSS("opacity", "1");
    await menuButton(page).tap();
    await page
      .getByRole("menuitem", { name: "Remove from My Bookshelf" })
      .tap();
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(
      page.getByRole("dialog", { name: "Remove from My Bookshelf" }),
    ).toBeVisible();
  });
});
