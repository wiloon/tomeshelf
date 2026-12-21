import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { startServer, type TestServer } from "./server";

// Estimated page numbers below the spread (ADR-0010 Page numbers, issue #128).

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
const title = "A Hand-Made Reading Book";
const hint =
  "Page numbers are estimates and change with window size and reading settings.";

async function openBook(page: Page, layout: "pages" | "scroll" = "pages") {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  const res = await page.request.put("/api/settings", {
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
  expect(res.status()).toBe(204);
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "reader.epub"));
  await expect(page.getByRole("status")).toHaveText(`Imported ${title}.`);
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText("Document One");
}

async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await settleSpread(page);
}

async function settleSpread(page: Page) {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}

function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

function nav(page: Page) {
  return page.getByRole("navigation", { name: "Reading order" });
}

function pageNumbers(page: Page) {
  return nav(page).getByTitle(hint);
}

// The shown numbers: the spread's first and last page and the page count.
async function numbers(page: Page) {
  await expect(pageNumbers(page)).toHaveText(/^\d+(–\d+)? \/ \d+$/);
  const text = (await pageNumbers(page).textContent()) ?? "";
  const [, first, last, total] =
    text.match(/^(\d+)(?:–(\d+))? \/ (\d+)$/) ?? [];
  const progress = nav(page).getByRole("progressbar", {
    name: "Estimated reading progress",
  });
  await expect(progress).toHaveAccessibleDescription(hint);
  await expect(progress).toHaveAttribute(
    "value",
    String(Number(last ?? first)),
  );
  await expect(progress).toHaveAttribute("max", String(Number(total)));
  return {
    first: Number(first),
    last: Number(last ?? first),
    total: Number(total),
  };
}

test("page numbers count the spread's pages and move with each turn", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await expect(pageNumbers(page)).toHaveText(/^1–2 \/ \d+$/);
  const before = await numbers(page);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/position"),
  );
  await nav(page).getByRole("button", { name: "Next" }).click();
  await expect(pageNumbers(page)).toHaveText(/^3–4 \/ \d+$/);
  expect((await numbers(page)).total).toBeGreaterThanOrEqual(before.total - 2);
  const response = await saved;
  expect(response.ok()).toBe(true);
  const positionURL = response.url();
  const locator = await (await page.request.get(positionURL)).json();
  const left = await article(page).evaluate((el) => el.scrollLeft);
  await nav(page).getByRole("progressbar").click();
  expect(await article(page).evaluate((el) => el.scrollLeft)).toBe(left);
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await expect(pageNumbers(page)).toHaveText(/^3–4 \/ \d+$/);
  expect(await (await page.request.get(positionURL)).json()).toEqual(locator);
});

test("reading forward, the next document's first page follows the last page shown", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  let last = 0;
  for (let turns = 0; turns < 60; turns++) {
    const shown = await numbers(page);
    expect(shown.last).toBeLessThanOrEqual(shown.total);
    last = shown.last;
    const previous = await pageNumbers(page).textContent();
    await nav(page).getByRole("button", { name: "Next" }).click();
    if (/\/read\/2$/.test(page.url())) {
      break;
    }
    await expect(pageNumbers(page)).not.toHaveText(previous ?? "");
  }
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  await expect(pageNumbers(page)).toHaveText(
    new RegExp(`^${last + 1}–${last + 2} / \\d+$`),
  );
});

test("resizing to one page and a larger font change the numbers", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  const wide = await numbers(page);
  expect(wide.last).toBe(wide.first + 1);

  // A phone shows one page, narrower than the text width: more pages.
  await resize(page, { width: 390, height: 800 });
  await expect(pageNumbers(page)).toHaveText(/^1 \/ \d+$/);
  const narrow = await numbers(page);
  expect(narrow.total).toBeGreaterThan(wide.total);

  await page.getByRole("button", { name: "Settings" }).click();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Increase font size" }).click();
  }
  await expect
    .poll(async () => (await numbers(page)).total)
    .toBeGreaterThan(narrow.total);
});

for (const size of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`page numbers sit below the article without covering it at ${size.width} px`, async ({
    page,
  }) => {
    await openBook(page);
    await resize(page, size);
    await expect(pageNumbers(page)).toBeVisible();
    const text = await article(page).boundingBox();
    const indicator = await pageNumbers(page).boundingBox();
    expect(text && indicator).toBeTruthy();
    if (text && indicator) {
      expect(indicator.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      expect(indicator.y + indicator.height).toBeLessThanOrEqual(size.height);
    }
  });
}

// Turns Next until the address names document n.
async function readTo(page: Page, n: number) {
  for (let turns = 0; turns < 120; turns++) {
    if (new RegExp(`/read/${n}$`).test(page.url())) {
      return;
    }
    await nav(page).getByRole("button", { name: "Next" }).click();
  }
  throw new Error(`never reached document ${n}`);
}

// A late-loading picture in the shown document: the controller re-lays it
// out as it does for a real load event.
async function lateImageLoad(page: Page, append?: string) {
  await article(page).evaluate((el, html) => {
    if (html) {
      const pre = document.createElement("pre");
      pre.textContent = html;
      el.append(pre);
    }
    const img = document.createElement("img");
    img.alt = "";
    el.prepend(img);
    img.dispatchEvent(new Event("load"));
  }, append);
  await settleSpread(page);
}

test("a picture loading late keeps the counts of documents read before", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(article(page)).toContainText("Document Three");
  // The last document's only page is the book's last page.
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  const final = await numbers(page);
  expect(final.last).toBe(final.total);
  const before = await pageNumbers(page).textContent();
  await lateImageLoad(page);
  await expect(pageNumbers(page)).toHaveText(before ?? "");
});

test("a document ending with a wide pre counts only the pages it shows", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(article(page)).toContainText("Document Three");
  // One line far wider than a page: its box scrolls inside its column.
  await lateImageLoad(page, `${"wide ".repeat(400)}end`);
  // The last document's only page is the book's last page.
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
});

test("the scroll layout shows no page numbers", async ({ page }) => {
  await openBook(page, "scroll");
  await expect(nav(page)).toBeVisible();
  await expect(pageNumbers(page)).toHaveCount(0);
  await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
});

test("changing Repeated lines keeps measured document counts on the next turn", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  await nav(page).getByRole("button", { name: "Previous" }).click();
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  const before = await numbers(page);
  expect(before.last).toBe(before.total - 1);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Increase repeated lines" }).click();
  await expect(page.getByRole("status", { name: "Repeated lines" })).toHaveText(
    "2",
  );
  await page.getByRole("button", { name: "Close" }).click();
  await nav(page).getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/\/read\/3$/);
  await expect(pageNumbers(page)).toHaveText(
    `${before.total} / ${before.total}`,
  );
  expect((await numbers(page)).total).toBe(before.total);
});

test("spread changes update the range and forget measured documents", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 960, height: 800 });
  await page.getByRole("button", { name: "Settings" }).click();
  for (let i = 0; i < 5; i++) {
    await page.getByRole("button", { name: "Increase text width" }).click();
  }
  const auto = await numbers(page);
  expect(auto.first).toBe(auto.last);
  const spread = page.getByLabel("Spread");
  await spread.selectOption("two");
  await expect(pageNumbers(page)).toHaveText(/^1–2 \/ \d+$/);
  await expect
    .poll(async () => (await numbers(page)).total)
    .toBeGreaterThan(auto.total);
  await page.getByRole("button", { name: "Close" }).click();
  await readTo(page, 3);
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  const footerBefore = await nav(page).boundingBox();
  const articleBefore = await article(page).boundingBox();
  await page.getByRole("button", { name: "Settings" }).click();
  await spread.selectOption("single");
  // This short document cannot supply a ratio on its own. Previously
  // measured documents must be forgotten even when their page counts were known.
  await expect(pageNumbers(page)).toHaveCount(0);
  await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  expect((await nav(page).boundingBox())?.height).toBe(footerBefore?.height);
  expect((await article(page).boundingBox())?.height).toBe(
    articleBefore?.height,
  );
});

for (const scenario of ["success", "failure", "resize"] as const) {
  test(`indicators disappear during document navigation (${scenario})`, async ({
    page,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => {
      if (/\/package\/.*\.xhtml$/.test(request.url()))
        requested.push(request.url());
    });
    await openBook(page);
    await resize(page, { width: 1280, height: 800 });
    await expect(pageNumbers(page)).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const target = scenario === "resize" ? "three" : "two";
    await page.route(`**/text/${target}.xhtml`, async (route) => {
      await held;
      if (scenario === "failure") await route.fulfill({ status: 500 });
      else await route.continue();
    });
    try {
      if (scenario === "resize") {
        await page.getByRole("button", { name: "Contents" }).click();
        await page.getByRole("link", { name: "Three", exact: true }).click();
      } else {
        await readTo(page, 2);
      }
      await expect(page.getByRole("status")).toHaveText("Loading…");
      await expect(pageNumbers(page)).toHaveCount(0);
      await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
      expect(requested).toHaveLength(2);
      if (scenario === "resize") {
        await resize(page, { width: 390, height: 800 });
      }
    } finally {
      release();
    }
    if (scenario === "resize") {
      await expect(article(page)).toContainText("Document Three");
      await expect(
        nav(page).getByRole("button", { name: "Next" }),
      ).toBeDisabled();
      await settleSpread(page);
      await expect(pageNumbers(page)).toHaveCount(0);
      await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
    } else if (scenario === "failure") {
      await expect(
        page.getByText("This document could not be loaded. Please try again."),
      ).toBeVisible();
      await expect(pageNumbers(page)).toHaveCount(0);
      await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
    } else {
      await expect(article(page)).toContainText("Document Two");
      await numbers(page);
    }
    expect(requested).toHaveLength(2);
  });
}
