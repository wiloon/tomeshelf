import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { expectCoverProgress } from "./cover-progress";
import { holdIdentity, positionHref, positionPuts } from "./reader-book";
import { startServer, type TestServer } from "./server";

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
const chapters = "A Hand-Made Book of Chapters";

const defaults = {
  fontSize: 18,
  lineHeight: 1.6,
  width: 38,
  theme: "light" as const,
  layout: "pages" as const,
  font: "default" as const,
  wheelTurnsPages: true,
  repeatedLines: 1,
};

async function saveSettings(
  page: Page,
  settings: {
    fontSize?: number;
    lineHeight?: number;
    repeatedLines?: number;
    width?: number;
    theme?: "light" | "dark" | "sepia";
    layout?: "pages" | "scroll";
    font?: "default" | "literata" | "charter" | "source-serif-4";
  } = {},
) {
  const res = await page.request.put("/api/settings", {
    data: { ...defaults, ...settings },
  });
  expect(res.status()).toBe(204);
}

async function setUp(page: Page, layout: "pages" | "scroll" = "pages") {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  await saveSettings(page, { layout });
  await page.goto("/");
}

async function importChapters(page: Page) {
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "chapters.epub"));
  await expect(page.getByRole("status")).toHaveText(`Imported ${chapters}.`);
}

async function openFromLibrary(page: Page) {
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText("CHAPTER I.");
  return new URL(page.url()).pathname.split("/")[2];
}

function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

async function historyEntries(page: Page, id: string) {
  const response = await page.request.get(`/api/books/${id}/history`);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function expectForwardStaysOnHistory(
  page: Page,
  id: string,
  row: Locator,
) {
  await page.goForward();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.history.state?.historyUnavailable)),
    )
    .toBe(false);
  await expect(row).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(article(page)).toHaveCount(0);
}

test("location history keeps the original book and account across an in-flight retry", async ({
  page,
  server,
}) => {
  await setUp(page, "scroll");
  await importReader(page);
  await importChapters(page);
  const first = await openFromLibrary(page);
  const url = `/api/books/${first}/history`;
  const requests: string[] = [];
  let retry = () => {};
  const held = new Promise<void>((resolve) => {
    retry = resolve;
  });
  await page.route(`**${url}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    requests.push(route.request().postData() ?? "");
    if (requests.length === 1) {
      await held;
      await route.fulfill({ status: 503 });
    } else await route.continue();
  });
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect.poll(() => requests.length).toBe(1);
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
  await expect(article(page)).toContainText("Document One");
  const second = new URL(page.url()).pathname.split("/")[2];
  await page.evaluate(() => window.scrollTo(0, 700));
  await expect
    .poll(() => historyEntries(page, second))
    .toMatchObject([
      { source: "scroll", locator: { href: "OEBPS/text/one.xhtml" } },
    ]);
  const mismatch = page.waitForResponse(
    (res) =>
      res.url().endsWith(url) &&
      res.request().method() === "POST" &&
      res.status() !== 503,
  );
  await page.context().addCookies([
    {
      name: "tomeshelf_session",
      value: addReader(server, "other"),
      url: server.url,
    },
  ]);
  retry();
  expect((await mismatch).status()).toBe(403);
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(await historyEntries(page, first)).toEqual([]);
});

test("location history skips an older provider and still saves resume", async ({
  page,
}) => {
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const { username, role } = await response.json();
    await route.fulfill({ response, json: { username, role } });
  });
  await setUp(page, "scroll");
  await importChapters(page);
  const requests: string[] = [];
  page.on("request", (req) => {
    if (/\/history(?:\/retention)?$/.test(new URL(req.url()).pathname))
      requests.push(req.url());
  });
  const id = await openFromLibrary(page);
  await expect(
    page.getByRole("link", { name: "Location history" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Location history" }),
  ).toHaveCount(0);
  const saved = page.waitForResponse(
    (res) =>
      res.url().endsWith("/position") &&
      res.request().method() === "PUT" &&
      res.ok(),
  );
  await page.evaluate(() => window.scrollTo(0, 800));
  await saved;
  expect(requests).toEqual([]);
  expect(await historyEntries(page, id)).toEqual([]);
});

test("bookmarks retain marked locations after history pruning and across layouts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 680 });
  await setUp(page);
  await importChapters(page);
  await importReader(page);
  const bookLink = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
  const id = (await bookLink.getAttribute("href"))?.split("/")[2] ?? "";
  const first = "OEBPS/text/one.xhtml";
  const second = "OEBPS/text/two.xhtml";
  const block = '[data-tomeshelf-block="82"]';
  const position = `/api/books/${id}/position`;
  const history = `/api/books/${id}/history`;
  const bookmarks = `/api/books/${id}/bookmarks?expectedAccount=reader`;
  await saveResumeFixture(page, id, first, 0);
  const marked = {
    href: second,
    locations: { progression: 0.5, cssSelector: block, characterOffset: 0 },
    clicked: { cssSelector: block, characterOffset: 0 },
  };
  expect(
    (
      await page.request.post(history, {
        data: { ...marked, source: "click", sequence: 1, tabId: "fixture" },
      })
    ).status(),
  ).toBe(204);

  await bookLink.click();
  await expect(article(page)).toContainText("Document One");
  const char = await firstCharacterBox(
    article(page).getByRole("heading", { name: "Document One" }),
  );
  await page.mouse.click(
    (char.left + char.right) / 2,
    (char.top + char.bottom) / 2,
  );
  const readResume = async () => (await page.request.get(position)).json();
  await expect.poll(async () => (await readResume()).clicked).toBeDefined();
  const resume = await readResume();
  const trigger = page.getByRole("button", { name: "Bookmarks", exact: true });
  const dialog = page.getByRole("dialog", { name: "Bookmarks" });
  await trigger.press("Enter");
  await expect(dialog.getByText("No bookmarks yet.")).toBeVisible();
  await dialog
    .getByRole("button", { name: "Save this location" })
    .press("Enter");
  await expect(dialog.getByText("Bookmark saved.")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: /Document 1 ·/ }),
  ).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  const historyLink = page.getByRole("link", { name: "Location history" });
  await expect(historyLink).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Location history" }),
  ).toHaveCount(0);
  await historyLink.click();
  await expect(
    page.getByRole("heading", { name: "Location history", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Location history" }),
  ).toHaveCount(0);
  await page
    .getByRole("listitem")
    .filter({ hasText: "Document 2" })
    .getByRole("button", { name: "Save bookmark" })
    .click();
  await expect(page.getByText("Bookmark saved.")).toBeVisible();
  const saved = await (await page.request.get(bookmarks)).json();
  expect(saved).toHaveLength(2);
  expect(saved[0].locator.clicked).toEqual(resume.clicked);
  expect(saved[1].locator).toMatchObject(marked);
  expect(await readResume()).toEqual(resume);

  await expect(page.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("spinbutton", { name: "History limit" }).fill("1");
  await page.getByRole("button", { name: "Save limit" }).click();
  await page.getByRole("button", { name: "Confirm save" }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem").first()).toContainText("Document 1");
  expect(await (await page.request.get(bookmarks)).json()).toHaveLength(2);
  await page.goBack();
  await expect(article(page)).toContainText("Document One");

  await page.setViewportSize({ width: 1040, height: 800 });
  await saveSettings(page, { fontSize: 24 });
  await page.route(`**${history}?*`, (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await historyLink.click();
  await expect(
    page.getByText("Could not load location history."),
  ).toBeVisible();
  await page.goBack();
  await expect(article(page)).toContainText("Document One");
  const jump = async () => {
    await trigger.click();
    await dialog.getByRole("button", { name: /Document 2 ·/ }).click();
    await expect(article(page)).toContainText("Document Two");
    await expect(dialog).toBeHidden();
  };
  await jump();
  await expect
    .poll(async () => {
      const line = await firstCharacterBox(article(page).locator(block));
      const mark = await page
        .locator("[data-tomeshelf-reading-mark]")
        .boundingBox();
      const middle = mark ? mark.y + mark.height / 2 : -1;
      return middle >= line.top && middle <= line.bottom;
    })
    .toBe(true);
  await expect
    .poll(async () => (await historyEntries(page, id))[0]?.source)
    .toBe("jump-arrival");
  expect(await readResume()).toEqual(resume);
  await page
    .getByRole("button", { name: "Return to reading position" })
    .click();
  await expect(article(page)).toContainText("Document One");
  expect(await readResume()).toEqual(resume);
  await jump();
  await page.getByRole("button", { name: "Continue reading here" }).click();
  await expect.poll(async () => (await readResume()).href).toBe(second);

  await trigger.click();
  await dialog
    .getByRole("listitem")
    .filter({ hasText: "Document 2" })
    .getByRole("button", { name: "Delete bookmark" })
    .click();
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await openFromLibrary(page);
  await trigger.click();
  await expect(dialog.getByText("No bookmarks yet.")).toBeVisible();
  await page.goto(`/books/${id}/read/2`);
  await trigger.click();
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await expect(
    dialog.getByRole("button", { name: /Document 1 ·/ }),
  ).toBeVisible();
});

test("location history restores marked documents and the reloaded viewing endpoint after eviction", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 680 });
  await setUp(page);
  await importReader(page);
  const link = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
  const id = (await link.getAttribute("href"))?.split("/")[2] ?? "";
  const first = "OEBPS/text/one.xhtml";
  const second = "OEBPS/text/two.xhtml";
  await saveResumeFixture(page, id, first, 0);
  const position = `/api/books/${id}/position`;
  const resume = await (await page.request.get(position)).json();
  const history = `/api/books/${id}/history`;
  const retention = `${history}/retention`;
  expect(
    (await page.request.put(retention, { data: { limit: 2 } })).status(),
  ).toBe(204);
  const block = '[data-tomeshelf-block="82"]';
  async function appendFixture(i: number, href: string) {
    const response = await page.request.post(history, {
      data: {
        href,
        locations: { progression: 0.5 },
        source: i === 0 ? "scroll" : "click",
        sequence: i + 1,
        tabId: "fixture",
        ...(i === 1
          ? {
              clicked: { cssSelector: block, characterOffset: 0 },
              locations: {
                progression: 0.5,
                cssSelector: block,
                characterOffset: 0,
              },
            }
          : {}),
      },
    });
    expect(response.status()).toBe(204);
  }
  await appendFixture(0, first);
  await appendFixture(1, second);
  await link.click();
  await expect(article(page)).toContainText("Document One");
  const back = page.getByRole("button", { name: "Location Back" });
  const forward = page.getByRole("button", { name: "Location Forward" });
  const historyLink = page.getByRole("link", { name: "Location history" });
  await expect(historyLink).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Location history" }),
  ).toHaveCount(0);
  await historyLink.click();
  await expect(
    page.getByRole("heading", { name: "Location history", exact: true }),
  ).toBeVisible();
  const rows = page.getByRole("listitem");
  await expect(rows.first()).toContainText("Click");
  await expect(rows.last()).toContainText("Scroll");
  await expect(rows.first().locator("time")).toBeVisible();
  await page.goBack();
  await expect(article(page)).toContainText("Document One");
  await back.press("Enter");
  await expect(article(page)).toContainText("Document Two");
  const mark = page.locator("[data-tomeshelf-reading-mark]");
  const markOnBlock = async () => {
    const line = await firstCharacterBox(article(page).locator(block));
    const arrow = await mark.boundingBox();
    const middle = arrow ? arrow.y + arrow.height / 2 : -1;
    return middle >= line.top && middle <= line.bottom;
  };
  await expect.poll(markOnBlock).toBe(true);
  await forward.click();
  await expect(article(page)).toContainText("Document One");
  await page.reload();
  await back.click();
  await expect(article(page)).toContainText("Document Two");
  await expect.poll(markOnBlock).toBe(true);
  await expect(page.getByText("Temporary navigation")).toBeVisible();
  await expect(forward).toBeEnabled();

  await historyLink.click();
  await page.route(`**/api/books/${id}/package/**one.xhtml`, (route) =>
    route.fulfill({ status: 500 }),
  );
  await rows
    .last()
    .getByRole("button", { name: /Document 1 ·/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(page.getByText("Could not open that location.")).toBeVisible();
  await page.unroute(`**/api/books/${id}/package/**one.xhtml`);
  await expectForwardStaysOnHistory(
    page,
    id,
    rows.last().getByRole("button", { name: /Document 1 ·/ }),
  );
  await page.goBack();
  await expect(article(page)).toContainText("Document Two");
  await expect.poll(markOnBlock).toBe(true);
  await expect(page.getByText("Temporary navigation")).toBeVisible();
  await expect(forward).toBeEnabled();

  await historyLink.click();
  const limit = page.getByRole("spinbutton", { name: "History limit" });
  await expect(limit).toHaveValue("2");
  expect(
    (await page.request.put(retention, { data: { limit: 4 } })).status(),
  ).toBe(204);
  await appendFixture(2, first);
  await appendFixture(3, second);
  const before = await historyEntries(page, id);
  expect(before).toHaveLength(4);
  await limit.fill("3");
  await page.getByRole("button", { name: "Save limit" }).click();
  await expect(
    page.getByText("The oldest entries beyond 3 are removed immediately.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirm save" }).click();
  await expect(rows).toHaveCount(3);
  await expect(page.getByText("History limit saved.")).toBeVisible();

  await page.goBack();
  await expect(article(page)).toContainText("Document Two");
  await expect.poll(markOnBlock).toBe(true);
  await expect(page.getByText("Temporary navigation")).toBeVisible();
  expect(await (await page.request.get(position)).json()).toEqual(resume);
  await expect(back).toBeDisabled();
  await expect(forward).toBeEnabled();
  await forward.click();
  await expect(article(page)).toContainText("Document One");

  await historyLink.click();
  await rows
    .last()
    .getByRole("button", { name: /Document 2 ·/ })
    .click();
  await expect(article(page)).toContainText("Document Two");
  await expect(back).toBeDisabled();
  await expect(forward).toBeDisabled();
  expect(await historyEntries(page, id)).toEqual(before.slice(0, 3));
  expect(await (await page.request.get(position)).json()).toEqual(resume);
});

test("Location history link works in Pages toolbar and Scroll dock including without Excerpts", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importReader(page);
  const bookLink = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
  const id = (await bookLink.getAttribute("href"))?.split("/")[2] ?? "";
  await bookLink.click();
  await expect(article(page)).toContainText("Document One");

  await expect(
    page.getByRole("button", { name: "Location history" }),
  ).toHaveCount(0);
  const pagesLink = page
    .locator(".reading-toolbar")
    .getByRole("link", { name: "Location history" });
  await expect(pagesLink).toHaveCount(1);
  await expect(
    page.locator(".reading-toolbar").getByRole("link", { name: "Excerpts" }),
  ).toHaveCount(1);
  await pagesLink.click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(
    page.getByRole("heading", { name: "Location history", exact: true }),
  ).toBeVisible();

  await saveSettings(page, { layout: "scroll" });
  await page.goto(`/books/${id}/read/1`);
  await expect(article(page)).toContainText("Document One");
  const scrollDock = page.locator(".reading-scroll-dock");
  await expect(scrollDock.getByRole("link", { name: "Excerpts" })).toHaveCount(
    1,
  );
  await expect(
    scrollDock.getByRole("link", { name: "Location history" }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Location history" }),
  ).toHaveCount(1);

  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: { ...data, privateHistory: true, privateExcerpts: false },
    });
  });
  await page.goto(`/books/${id}/read/1`);
  await expect(article(page)).toContainText("Document One");
  await expect(page.locator('[data-reading-mode="normal"]')).toBeVisible();
  await expect(page.getByRole("link", { name: "Excerpts" })).toHaveCount(0);
  const scrollLink = scrollDock.getByRole("link", { name: "Location history" });
  await expect(scrollLink).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Location history" }),
  ).toHaveCount(1);
  await scrollLink.click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(
    page.getByRole("heading", { name: "Location history", exact: true }),
  ).toBeVisible();
});

test("direct entry on Location history handles delayed, saved, absent, and failed lookup and placement", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importReader(page);
  const bookLink = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
  const id = (await bookLink.getAttribute("href"))?.split("/")[2] ?? "";
  const first = "OEBPS/text/one.xhtml";
  const second = "OEBPS/text/two.xhtml";
  const block = '[data-tomeshelf-block="82"]';
  const position = `/api/books/${id}/position`;
  const history = `/api/books/${id}/history`;

  expect(
    (
      await page.request.post(history, {
        data: {
          href: first,
          locations: { progression: 0 },
          source: "scroll",
          sequence: 1,
          tabId: "fixture",
        },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await page.request.post(history, {
        data: {
          href: second,
          locations: {
            progression: 0.5,
            cssSelector: block,
            characterOffset: 0,
          },
          clicked: { cssSelector: block, characterOffset: 0 },
          source: "click",
          sequence: 2,
          tabId: "fixture",
        },
      })
    ).status(),
  ).toBe(204);
  const beforeHistory = await historyEntries(page, id);
  expect(beforeHistory).toHaveLength(2);

  // Failed resume lookup returns to the history page with feedback.
  await page.route(`**${position}`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 500 })
      : route.continue(),
  );
  await page.goto(`/books/${id}/history`);
  await page.getByRole("button", { name: /Document 2 ·/ }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(page.getByText("Could not open that location.")).toBeVisible();
  expect(await historyEntries(page, id)).toEqual(beforeHistory);
  await page.unroute(`**${position}`);
  await expectForwardStaysOnHistory(
    page,
    id,
    page.getByRole("button", { name: /Document 2 ·/ }),
  );

  // Failed placement (document fetch failure) returns with feedback.
  await page.route(`**/api/books/${id}/package/**two.xhtml`, (route) =>
    route.fulfill({ status: 500 }),
  );
  await page.getByRole("button", { name: /Document 2 ·/ }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/history$`));
  await expect(page.getByText("Could not open that location.")).toBeVisible();
  expect(await historyEntries(page, id)).toEqual(beforeHistory);
  await page.unroute(`**/api/books/${id}/package/**two.xhtml`);
  await expectForwardStaysOnHistory(
    page,
    id,
    page.getByRole("button", { name: /Document 2 ·/ }),
  );

  // Confirmed absent resume starts ordinary reading with exact placement.
  await page.goto(`/books/${id}/history`);
  await page.getByRole("button", { name: /Document 2 ·/ }).click();
  await expect(article(page)).toContainText("Document Two");
  await expect(page.locator('[data-reading-mode="normal"]')).toBeVisible();
  await expect(page.getByText("Temporary navigation")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Location Back" }),
  ).toBeEnabled();
  const markOnBlock = async () => {
    const line = await firstCharacterBox(article(page).locator(block));
    const arrow = await page
      .locator("[data-tomeshelf-reading-mark]")
      .boundingBox();
    const middle = arrow ? arrow.y + arrow.height / 2 : -1;
    return (
      line.left >= 0 &&
      line.right <= (page.viewportSize()?.width ?? 0) &&
      middle >= line.top &&
      middle <= line.bottom
    );
  };
  await expect.poll(markOnBlock).toBe(true);
  expect(await historyEntries(page, id)).toEqual(beforeHistory);

  // Delayed saved resume lookup waits before committing cursor and starts temporary mode.
  await saveResumeFixture(page, id, first, 0);
  const savedResume = await (await page.request.get(position)).json();
  let releaseLookup!: () => void;
  const lookupGate = new Promise<void>((resolve) => {
    releaseLookup = resolve;
  });
  await page.route(`**${position}`, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await lookupGate;
    await route.continue();
  });
  await page.goto(`/books/${id}/history`);
  await page.getByRole("button", { name: /Document 2 ·/ }).click();
  await expect(page.getByText("Loading…")).toBeVisible();
  await expect(article(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Location Back" }),
  ).toBeDisabled();

  releaseLookup();
  await expect(article(page)).toContainText("Document Two");
  await expect.poll(markOnBlock).toBe(true);
  await page.unroute(`**${position}`);
  await expect(page.getByText("Temporary navigation")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Location Back" }),
  ).toBeEnabled();
  expect(await historyEntries(page, id)).toEqual(beforeHistory);
  expect(await (await page.request.get(position)).json()).toEqual(savedResume);

  await page
    .getByRole("button", { name: "Return to reading position" })
    .click();
  await expect(article(page)).toContainText("Document One");
  await expect(page.getByText("Temporary navigation")).toBeHidden();
  expect(await (await page.request.get(position)).json()).toEqual(savedResume);

  await page.goto(`/books/${id}/history`);
  await page.getByRole("button", { name: /Document 2 ·/ }).click();
  await expect(article(page)).toContainText("Document Two");
  await expect(page.getByText("Temporary navigation")).toBeVisible();
  await page.getByRole("button", { name: "Continue reading here" }).click();
  await expect(page.getByText("Temporary navigation")).toBeHidden();
  await expect
    .poll(async () => (await (await page.request.get(position)).json()).href)
    .toBe(second);
  expect(await historyEntries(page, id)).toEqual(beforeHistory);
});

for (const layout of ["pages", "scroll"] as const) {
  test(`location history records exact normal and temporary moves in ${layout}`, async ({
    page,
  }) => {
    await setUp(page, layout);
    await importReader(page);
    await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
    await expect(article(page)).toContainText("Document One");
    const id = new URL(page.url()).pathname.split("/")[2];
    const position = `/api/books/${id}/position`;
    const puts = positionPuts(page);
    const source = layout === "pages" ? "click" : "scroll";
    const move = async () => {
      if (layout === "scroll") {
        await page.evaluate(() => {
          window.scrollBy(0, 300);
          requestAnimationFrame(() => window.scrollBy(0, 300));
        });
        return;
      }
      const { x, y } = await article(page)
        .locator("h1")
        .evaluate((heading) => {
          const range = document.createRange();
          range.setStart(heading.firstChild as Text, 3);
          range.setEnd(heading.firstChild as Text, 4);
          const box = range.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        });
      await page.mouse.click(x, y);
    };
    await move();
    await expect.poll(() => puts.length).toBe(1);
    await expect
      .poll(async () => (await historyEntries(page, id)).length)
      .toBe(1);
    const resume = await (await page.request.get(position)).json();
    expect(resume.href).toBe("OEBPS/text/one.xhtml");
    expect(resume.locations.cssSelector).toMatch(/data-tomeshelf-block/);
    expect(resume.locations.characterOffset).toEqual(expect.any(Number));
    if (layout === "pages") {
      expect(resume.clicked).toMatchObject({
        cssSelector: '[data-tomeshelf-block="1"]',
        characterOffset: 3,
      });
    }
    expect(await historyEntries(page, id)).toMatchObject([
      { source, locator: resume },
    ]);
    await page.getByRole("button", { name: "Contents" }).dispatchEvent("click");
    await page.getByRole("link", { name: "Two", exact: true }).click();
    await expect(article(page)).toContainText("Document Two");
    const arrival = {
      href: "OEBPS/text/two.xhtml",
      locations: {
        cssSelector: '[data-tomeshelf-block="1"]',
        characterOffset: 0,
      },
    };
    await expect
      .poll(() => historyEntries(page, id))
      .toMatchObject([
        { source: "jump-arrival", locator: arrival },
        { source, locator: resume },
      ]);
    await move();
    await expect
      .poll(async () => (await historyEntries(page, id)).length)
      .toBe(3);
    const [temporary] = await historyEntries(page, id);
    expect(temporary).toMatchObject({
      source,
      locator: { href: arrival.href },
    });
    if (layout === "pages") {
      expect(temporary.locator.clicked).toMatchObject({
        cssSelector: '[data-tomeshelf-block="1"]',
        characterOffset: 3,
      });
    } else {
      expect(temporary.locator.locations.cssSelector).not.toBe(
        arrival.locations.cssSelector,
      );
    }
    await page
      .getByRole("button", { name: "Return to reading position" })
      .click();
    await expect(article(page)).toContainText("Document One");
    expect(await (await page.request.get(position)).json()).toEqual(resume);
    expect(await historyEntries(page, id)).toHaveLength(3);
    expect(puts).toHaveLength(1);
  });
}

// Only the admin can be created through the app; give another reader a session.
function addReader(server: TestServer, username: string): string {
  const db = new DatabaseSync(path.join(server.dataDir, "tomeshelf.db"));
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    const user = db
      .prepare(
        "INSERT INTO users (username, password_hash) VALUES (?, 'not a real hash') RETURNING id",
      )
      .get(username) as { id: number };
    const token = randomBytes(32).toString("base64url");
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    ).run(
      createHash("sha256").update(token).digest(),
      user.id,
      Math.floor(Date.now() / 1000) + 3600,
    );
    return token;
  } finally {
    db.close();
  }
}

test("turning a spread saves a debounced position and the library resumes there", async ({
  page,
  browser,
  server,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const gridCard = page
    .getByRole("list", { name: "All books" })
    .getByRole("link", { name: new RegExp(chapters) });
  await expect(gridCard.getByRole("progressbar")).toHaveCount(0);
  await expect(gridCard).not.toHaveAccessibleName(/%/);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const body = puts.at(-1)?.postDataJSON() as
    | {
        href: string;
        sequence: number;
        tabId: string;
        locations: { progression: number; cssSelector?: string };
      }
    | undefined;
  expect(body?.sequence).toBeGreaterThanOrEqual(1);
  expect(body?.tabId).toBeTruthy();
  expect(body?.locations.progression).toBeGreaterThan(0);
  const savedBlock = body?.locations.cssSelector;
  expect(savedBlock).toMatch(/^\[data-tomeshelf-block="\d+"\]$/);
  // The saved block is the one that holds the first visible character.
  const visible = await page.evaluate((selector) => {
    const el = document.getElementById("tomeshelf-content");
    const block = el?.querySelector(selector ?? "");
    if (!el || !(block instanceof Element)) return false;
    const box = el.getBoundingClientRect();
    const at = block.getBoundingClientRect();
    return at.right > box.left && at.left < box.right;
  }, savedBlock);
  expect(visible).toBe(true);

  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(gridCard).toBeVisible();
  const response = await page.request.get(`/api/books/${id}/position`);
  expect(response.status()).toBe(200);
  const saved = (await response.json()) as {
    locations: { totalProgression: number };
  };
  await expect
    .poll(() => historyEntries(page, id))
    .toMatchObject([{ source: "page-turn", locator: saved }]);
  const expected = Math.max(
    0,
    Math.min(100, Math.floor(saved.locations.totalProgression * 100)),
  );
  expect(expected).toBeGreaterThan(0);
  await expectCoverProgress(gridCard, expected);

  const other = await browser.newContext({
    baseURL: server.url,
    storageState: await page.context().storageState(),
  });
  const fresh = await other.newPage();
  await fresh.goto("/");
  await fresh.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(fresh).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(fresh)).toContainText("CHAPTER");
  await expect
    .poll(async () =>
      fresh.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        return el instanceof HTMLElement ? el.scrollLeft : 0;
      }),
    )
    .toBeGreaterThan(0);
  await other.close();
});

test("the same resume URL restores the latest book and Locator without saving", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUp(page);
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);

  async function saveAndResume(text: string) {
    await expect(article(page)).toContainText(text);
    const documentURL = new URL(page.url()).pathname;
    const bookURL = documentURL.slice(0, documentURL.lastIndexOf("/"));
    const positionURL = `/api${bookURL.slice(0, -"/read".length)}/position`;
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith(positionURL) &&
        response.request().method() === "PUT" &&
        response.request().postDataJSON().locations.progression > 0,
    );
    await page
      .getByRole("navigation", { name: "Reading order" })
      .getByRole("button", { name: "Next" })
      .click();
    expect((await saved).status()).toBe(204);
    const locator = await (await page.request.get(positionURL)).json();
    const selector = locator.locations.cssSelector;
    expect(selector).toMatch(/^\[data-tomeshelf-block="\d+"\]$/);
    const spreadStart = () => article(page).evaluate((el) => el.scrollLeft);
    const savedSpread = await spreadStart();
    expect(savedSpread).toBeGreaterThan(0);

    await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
    await expect(
      page.getByRole("link", { name: "Resume", exact: true }),
    ).toHaveAttribute("href", bookURL);

    const putsBeforeResume = puts.length;
    await page.goto("/resume");
    await expect(page).toHaveURL(documentURL);
    await expect(article(page)).toContainText(text);
    await expect.poll(() => blockOnScreen(page, selector)).toBe(true);
    await expect
      .poll(async () => Math.abs((await spreadStart()) - savedSpread))
      .toBeLessThan(2);
    // Observe the whole restore, including the reader's 500 ms save debounce.
    await page.waitForTimeout(800);
    expect(puts).toHaveLength(putsBeforeResume);
    expect(await (await page.request.get(positionURL)).json()).toEqual(locator);
    await page.goBack();
    await expect(page).toHaveURL("/");
  }

  await saveAndResume("CHAPTER I.");
  await importReader(page);
  const book = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
  await page.goto(`${await book.getAttribute("href")}/2`);
  await expect(page).toHaveURL(/\/read\/2$/);
  await saveAndResume("Document Two");
});

async function saveResumeFixture(
  page: Page,
  id: string,
  href: string,
  progression = 0.5,
) {
  const saved = await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "resume-fixture",
      sequence: 1,
      href,
      locations: { progression },
    },
  });
  expect(saved.status()).toBe(204);
}

test("bookmark sign-in resumes the account that signs in", async ({
  page,
  server,
}) => {
  await setUp(page);
  const member = { username: "member", password: "member password" };
  expect(
    (await page.request.post("/api/admin/accounts", { data: member })).status(),
  ).toBe(201);
  await importChapters(page);
  const adminBook = await openFromLibrary(page);
  await saveResumeFixture(page, adminBook, "OEBPS/text/book.xhtml");
  await page.goto("/");
  await importReader(page);
  const memberBook = page.getByRole("link", {
    name: /A Hand-Made Reading Book/,
  });
  await expect(memberBook).toBeVisible();
  const memberBookURL = (await memberBook.getAttribute("href")) ?? "";
  expect(memberBookURL).toMatch(/^\/books\/[^/]+\/read$/);

  expect(
    (await page.request.post("/api/session", { data: member })).status(),
  ).toBe(204);
  await saveResumeFixture(
    page,
    memberBookURL.split("/")[2],
    "OEBPS/text/two.xhtml",
  );
  const db = new DatabaseSync(path.join(server.dataDir, "tomeshelf.db"));
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    db.prepare(
      "UPDATE sessions SET expires_at = 0 WHERE user_id = (SELECT id FROM users WHERE username = ?)",
    ).run(member.username);
  } finally {
    db.close();
  }
  expect((await page.request.get("/api/me")).status()).toBe(401);

  async function signIn(username: string, password: string) {
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
  }

  await page.goto("/healthz");
  await page.goto("/resume");
  await expect(page).toHaveURL("/signin?intent=resume");
  await signIn("reader", "reader password");
  await expect(page).toHaveURL(`/books/${adminBook}/read/1`);
  await expect(article(page)).toContainText("CHAPTER I.");
  await page.goBack();
  await expect(page).toHaveURL("/healthz");

  expect((await page.request.delete("/api/session")).status()).toBe(204);
  await page.goto("/resume");
  await expect(page).toHaveURL("/signin?intent=resume");
  await signIn(member.username, member.password);
  await expect(page).toHaveURL(`${memberBookURL}/2`);
  await expect(article(page)).toContainText("Document Two");

  for (const path of [
    "/signin",
    "/signin?intent=https%3A%2F%2Fexample.invalid",
  ]) {
    expect((await page.request.delete("/api/session")).status()).toBe(204);
    await page.goto(path);
    await signIn(member.username, member.password);
    await expect(page).toHaveURL("/");
    await expect(
      page.getByRole("heading", { name: "My Bookshelf" }),
    ).toBeVisible();
  }
});

test.describe("resume catalog", () => {
  for (const outcome of ["removed book", "catalog error", "manifest 404"]) {
    test(outcome, async ({ page }) => {
      await setUp(page);
      await importChapters(page);
      const id = await openFromLibrary(page);
      await saveResumeFixture(page, id, "OEBPS/text/book.xhtml");
      await page.goto("/");
      await expect(
        page.getByRole("link", { name: "Resume", exact: true }),
      ).toHaveAttribute("href", `/books/${id}/read`);

      const catalog = "**/api/library/books";
      if (outcome === "removed book") {
        await importReader(page);
        expect(
          (await page.request.delete(`/api/library/books/${id}`)).status(),
        ).toBe(204);
      } else if (outcome === "catalog error") {
        await page.route(catalog, (route) => route.fulfill({ status: 503 }));
      } else {
        await page.route(`**/api/books/${id}/manifest`, (route) =>
          route.fulfill({ status: 404 }),
        );
      }

      const catalogRead = page.waitForResponse(
        (res) => res.url().endsWith("/api/library/books"),
        { timeout: 5000 },
      );
      await page.goto("/resume");
      const response = await catalogRead;
      expect(response.status()).toBe(outcome === "catalog error" ? 503 : 200);
      if (outcome === "removed book") {
        const available = await response.json();
        expect(available).toMatchObject([
          { title: "A Hand-Made Reading Book" },
        ]);
        expect(available[0]).not.toHaveProperty("savedAt");
        await expect(page).toHaveURL("/");
        await expect(
          page.getByRole("heading", { name: "My Bookshelf" }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole("link", { name: "Back to My Bookshelf" }),
        ).toHaveAttribute("href", "/");
        if (outcome === "catalog error") {
          await expect(page).toHaveURL("/resume");
          await expect(page.getByRole("alert")).toContainText(
            "The library could not be loaded.",
          );
        } else {
          await expect(page).toHaveURL(`/books/${id}/read`);
          await expect(page.getByRole("alert")).toHaveText(
            "This book or document was not found in your library.",
          );
        }
      }
    });
  }
});

test("scroll layout saves and restores to the stored text", async ({
  page,
  browser,
  server,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 800));
  await expect.poll(() => puts.length).toBeGreaterThan(0);

  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  const other = await browser.newContext({
    baseURL: server.url,
    storageState: await page.context().storageState(),
  });
  const fresh = await other.newPage();
  await fresh.goto("/");
  await fresh.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(fresh).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(async () => fresh.evaluate(() => window.scrollY))
    .toBeGreaterThan(100);
  await other.close();
});

test("scroll reload recovers the tab's text without replacing a newer remote position", async ({
  page,
  context,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.evaluate(() => window.scrollTo(0, 800));
  await expect.poll(() => puts.length).toBe(1);
  const before = await page.evaluate(() => window.scrollY);
  const anchor = puts[0]?.postDataJSON().locations.cssSelector as string;
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(article(other)).toContainText("CHAPTER I.");
  const otherPuts = positionPuts(other);
  const saved = other.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/position"),
  );
  await other.evaluate(() => window.scrollTo(0, 1600));
  await other.getByRole("button", { name: "Continue reading here" }).click();
  expect((await saved).ok()).toBe(true);
  expect(otherPuts).toHaveLength(1);
  const url = `/api/books/${id}/position`;
  const newer = await (await other.request.get(url)).json();
  expect(newer.locations.cssSelector).not.toBe(anchor);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(before - 50);
  await expect(article(page).locator(anchor)).toBeInViewport();
  await page.waitForTimeout(800);
  expect(puts).toHaveLength(1);
  expect(await (await page.request.get(url)).json()).toEqual(newer);
  await other.close();
});

for (const outcome of ["earlier", "absent", "failed"] as const) {
  test(`an early move waits for the direct address resume lookup: ${outcome}`, async ({
    page,
  }) => {
    await setUp(page, outcome === "earlier" ? "pages" : "scroll");
    await importChapters(page);
    const id = await openFromLibrary(page);
    const position = `/api/books/${id}/position`;
    if (outcome !== "absent") {
      if (outcome === "earlier") {
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await saveSettings(page, { layout: "scroll" });
      } else {
        await page.evaluate(() => window.scrollTo(0, 1200));
      }
      await expect
        .poll(async () => (await page.request.get(position)).status())
        .toBe(200);
    }
    const puts = positionPuts(page);
    const saved = await (await page.request.get(position)).text();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${position}`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await held;
      if (outcome === "failed") return route.fulfill({ status: 503 });
      return route.continue();
    });
    const lookup = page.waitForResponse((response) =>
      response.url().endsWith(position),
    );
    try {
      await page.goto(`/books/${id}/read/1`);
      await expect(article(page)).toContainText("CHAPTER I.");
      await page.evaluate(() => window.scrollTo(0, 400));
      await settleFrames(page);
      await hidePage(page, "pagehide");
      expect(puts).toHaveLength(0);
    } finally {
      release();
    }
    await lookup;
    const back = page.getByRole("button", {
      name: "Return to reading position",
    });
    if (outcome === "earlier") {
      await expect(back).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    } else if (outcome === "failed") {
      await expect(page.getByRole("alert")).toContainText(
        "The reading position could not be loaded.",
      );
    } else {
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    }
    await page.evaluate(() => window.scrollTo(0, 900));
    if (outcome === "absent") {
      await expect.poll(() => puts.length).toBe(1);
      await expect(back).toHaveCount(0);
    } else {
      await settleFrames(page);
      await hidePage(page, "pagehide");
      expect(puts).toHaveLength(0);
      expect(await (await page.request.get(position)).text()).toBe(saved);
    }
  });
}

test("leaving a document flushes its pending position", async ({ page }) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 600));
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  // Well inside the 500 ms debounce: the departing save goes out at once.
  await expect.poll(() => puts.length, { timeout: 300 }).toBeGreaterThan(0);
  const last = puts.at(-1)?.postDataJSON() as { href: string } | undefined;
  expect(last?.href).toContain("book.xhtml");
});

test("My Bookshelf flushes a pending spread position before the debounce", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUp(page);
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  expect(await article(page).evaluate((el) => el.scrollLeft)).toBeGreaterThan(
    0,
  );
  expect(puts).toHaveLength(0);
  const departing = page.waitForRequest(
    (req) => req.method() === "PUT" && req.url().endsWith("/position"),
    { timeout: 300 },
  );
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  const saved = (await departing).postDataJSON();
  expect(saved.href).toContain("book.xhtml");
  expect(saved.locations.progression).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("list", { name: "All books" })).toBeVisible();
});

// Records the keepalive flag of every position PUT the page sends.
async function recordKeepalive(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __keepalive: boolean[] };
    w.__keepalive = [];
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (init?.method === "PUT" && String(input).endsWith("/position")) {
        w.__keepalive.push(init.keepalive === true);
      }
      return original(input, init);
    };
  });
}

// Lets the scroll events of an earlier scroll reach the page's listeners.
function settleFrames(page: Page) {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

function hidePage(page: Page, mode: "hidden" | "pagehide" = "hidden") {
  return page.evaluate((m) => {
    if (m === "pagehide") {
      window.dispatchEvent(new Event("pagehide"));
      return;
    }
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, mode);
}

test("hiding the page sends a pending position at once, as keepalive", async ({
  page,
}) => {
  await recordKeepalive(page);
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 500));
  await settleFrames(page);
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  await hidePage(page);
  // Inside the 500 ms debounce, so only the hide can have sent it.
  await expect.poll(() => puts.length, { timeout: 300 }).toBeGreaterThan(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __keepalive: boolean[] }).__keepalive,
    ),
  ).toEqual([true]);
});

test("pagehide sends a pending position as keepalive while still visible", async ({
  page,
}) => {
  await recordKeepalive(page);
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 500));
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
  await settleFrames(page);
  await hidePage(page, "pagehide");
  await expect.poll(() => puts.length, { timeout: 300 }).toBeGreaterThan(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __keepalive: boolean[] }).__keepalive,
    ),
  ).toEqual([true]);
});

test("hiding the page without a move since the last save sends nothing", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 500));
  await expect.poll(() => puts.length).toBe(1);
  await page.waitForTimeout(300);
  await hidePage(page);
  await hidePage(page, "pagehide");
  await page.waitForTimeout(800);
  expect(puts).toHaveLength(1);
});

test("a failed position save is sent again on hide", async ({ page }) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  let failing = true;
  await page.route("**/api/books/*/position", async (route) => {
    if (route.request().method() === "PUT" && failing) {
      await route.fulfill({ status: 500, body: '{"error":"boom"}' });
      return;
    }
    await route.continue();
  });
  const puts = positionPuts(page);
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect.poll(() => puts.length).toBe(1);
  await page.waitForTimeout(300);
  failing = false;
  await hidePage(page);
  await expect.poll(() => puts.length, { timeout: 2000 }).toBe(2);
});

test("a failed position save cannot follow a different user into their session", async ({
  page,
  server,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  await page.route("**/api/books/*/position", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500 })
      : route.fallback(),
  );
  const failedSave = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      /\/api\/books\/[^/]+\/position$/.test(response.url()) &&
      response.status() === 500,
  );
  await page.evaluate(() => window.scrollTo(0, 500));
  await failedSave;
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page.locator("header [aria-haspopup=menu]").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  const puts = positionPuts(page);
  await page.context().addCookies([
    {
      name: "tomeshelf_session",
      value: addReader(server, "other"),
      url: server.url,
    },
  ]);
  await page.unrouteAll();
  // Keep the same document alive so a leaked queue and its listeners survive.
  await page.evaluate(() => {
    history.pushState({}, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByLabel("Import an EPUB")).toBeVisible();
  await hidePage(page);
  await hidePage(page, "pagehide");
  await page.waitForTimeout(800);
  expect(puts).toHaveLength(0);
});

test("late identity and a resize after restoring or after moving save nothing", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const release = await holdIdentity(page, "reader");
  await page.reload();
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect(
    page.getByRole("button", { name: "reader", exact: true }),
  ).toHaveCount(0);
  const puts = positionPuts(page);

  await page.evaluate(() => window.scrollTo(0, 400));
  await settleFrames(page);
  expect(puts).toHaveLength(0);
  release();
  await expect(
    page.getByRole("button", { name: "reader", exact: true }),
  ).toBeVisible();

  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/position"),
  );
  await page.evaluate(() => window.scrollTo(0, 800));
  expect((await saved).ok()).toBe(true);
  await expect.poll(() => puts.length).toBe(1);
  const stored = puts[0]?.postDataJSON().locations.cssSelector;
  const positionURL = `/api/books/${id}/position`;
  const locator = await (await page.request.get(positionURL)).json();
  await page.unroute("**/api/me");

  await page.setViewportSize({ width: 768, height: 700 });
  await page.waitForTimeout(1200);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(1200);
  expect(puts).toHaveLength(1);
  expect(puts[0]?.postDataJSON().locations.cssSelector).toBe(stored);

  expect(await (await page.request.get(positionURL)).json()).toEqual(locator);

  // Reopen (restore), resize, and nothing is sent.
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(100);
  const after = positionPuts(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.waitForTimeout(1200);
  expect(after).toHaveLength(0);
});

test("pages layout: a resize saves nothing", async ({ page }) => {
  await setUp(page, "pages");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBe(1);
  await page.waitForTimeout(700);
  await page.setViewportSize({ width: 768, height: 800 });
  await page.waitForTimeout(1200);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(1200);
  expect(puts).toHaveLength(1);
});

test("pages layout: an extension's scrollIntoView is a move that is saved", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);

  const target = await page.evaluate(() => {
    const el = document.getElementById("tomeshelf-content");
    if (!(el instanceof HTMLElement)) return null;
    const box = el.getBoundingClientRect();
    for (const block of el.querySelectorAll("[data-tomeshelf-block]")) {
      if (block.getBoundingClientRect().left - box.left > box.width) {
        block.scrollIntoView({ inline: "start" });
        return block.getAttribute("data-tomeshelf-block");
      }
    }
    return null;
  });
  expect(target).not.toBeNull();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;
  // The saved block is on the spread that the scroll settled on.
  const shown = await page.evaluate((selector) => {
    const el = document.getElementById("tomeshelf-content");
    const block = el?.querySelector(selector);
    if (!el || !block) return false;
    const box = el.getBoundingClientRect();
    const at = block.getBoundingClientRect();
    return at.right > box.left && at.left < box.right;
  }, saved);
  expect(shown).toBe(true);
});

test("arriving at the next document saves the arrival without any scrolling", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.waitForTimeout(500);
  expect(puts).toHaveLength(0);

  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect.poll(() => puts.length).toBe(1);
  const stored = await page.request.get(`/api/books/${id}/position`);
  expect((await stored.json()).href).toBe(puts[0]?.postDataJSON().href);
});

test("reload immediately after Previous recovers the previous document's last spread", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/books/${id}/read/2`);
  await expect(article(page)).toContainText("A short note");
  await page.getByRole("button", { name: "reader" }).waitFor();
  const puts = positionPuts(page);
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("CHAPTER I.");
  const lastBlock = article(page).locator("[data-tomeshelf-block]").last();
  await expect(lastBlock).toBeInViewport();
  await page.reload();
  await expect(lastBlock).toBeInViewport();
  const arrivalPuts = puts.length;
  await page.waitForTimeout(800);
  expect(puts).toHaveLength(arrivalPuts);
  await page
    .getByRole("button", { name: "Return to reading position" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
});

test("pages layout: a position saved at two pages restores at one page and after leaving and returning", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const next = page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" });
  await next.click();
  await next.click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  await page.waitForTimeout(700);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;

  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("CHAPTER");
  // The page shown at one-page width holds the saved block.
  await expect
    .poll(() =>
      page.evaluate((selector) => {
        const el = document.getElementById("tomeshelf-content");
        const block = el?.querySelector(selector);
        if (!el || !block) return false;
        const box = el.getBoundingClientRect();
        const at = block.getBoundingClientRect();
        return at.right > box.left && at.left < box.right;
      }, saved),
    )
    .toBe(true);
});

test("choosing the current contents entry, then switching layout, saves nothing", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "toc.epub"));
  await expect(page.getByRole("status")).toHaveText(
    "Imported A Hand-Made Book With Contents.",
  );
  await page
    .getByRole("link", { name: /A Hand-Made Book With Contents/ })
    .click();
  await expect(article(page)).toContainText("CHAPTER I.");
  const puts = positionPuts(page);

  await page.getByRole("button", { name: "Contents" }).click();
  const panel = page.getByRole("navigation", { name: "Table of contents" });
  await panel.getByRole("link", { name: "The Book" }).click();
  await page.waitForTimeout(500);
  puts.length = 0;

  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Reading settings" });
  await settings.getByRole("radio", { name: "Pages", exact: true }).check();
  await page.waitForTimeout(1200);
  expect(puts).toHaveLength(0);
});

test("restore falls back when the quote then the block are missing", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);

  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-tab",
      sequence: 1,
      href: "OEBPS/text/book.xhtml",
      locations: {
        progression: 0.2,
        cssSelector: '[data-tomeshelf-block="3"]',
        characterOffset: 0,
      },
      text: {
        before: "",
        highlight: "no-such-quote-anywhere-in-the-book",
        after: "",
      },
    },
  });

  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("Chapter I begins.");
  const topText = await page.evaluate(() => {
    const articleEl = document.getElementById("tomeshelf-content");
    if (!articleEl) return "";
    const edge = 8;
    for (const el of articleEl.querySelectorAll("[data-tomeshelf-block]")) {
      const box = el.getBoundingClientRect();
      if (box.bottom > edge && box.top < window.innerHeight) {
        return (el.textContent ?? "").trim().slice(0, 18);
      }
    }
    return "";
  });
  expect(topText.startsWith("Chapter I begins")).toBe(true);

  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-tab",
      sequence: 3,
      href: "OEBPS/text/book.xhtml",
      locations: {
        progression: 0.35,
        cssSelector: '[data-tomeshelf-block="999"]',
        characterOffset: 0,
      },
    },
  });
  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(async () => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(50);
});

test("restoring a position does not save until the reader moves", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      /\/position$/.test(response.url()),
  );
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await saved;
  await page.goto("/");
  const puts = positionPuts(page);
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(100);
  await page.waitForTimeout(1000);
  expect(puts).toHaveLength(0);
});

test("a position 404 opens document 1 with no message; a 5xx shows the message", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  await page.route("**/api/books/*/position", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 404, body: '{"error":"not found"}' });
      return;
    }
    await route.continue();
  });
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect(
    page.getByText("The reading position could not be loaded."),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await page.unroute("**/api/books/*/position");
  await page.route("**/api/books/*/position", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 500, body: '{"error":"boom"}' });
      return;
    }
    await route.continue();
  });
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(
    page.getByText("The reading position could not be loaded."),
  ).toBeVisible();
});

test("opening Next in another tab then switching layout saves nothing", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const next = page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" });
  const puts = positionPuts(page);
  await next.dispatchEvent("click", { ctrlKey: true });
  await page.getByRole("button", { name: "Settings" }).click();
  await page
    .getByRole("dialog", { name: "Reading settings" })
    .getByRole("radio", { name: "Pages", exact: true })
    .check();
  await page.waitForTimeout(1200);
  expect(puts).toHaveLength(0);
});

function blockOnScreen(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const el = document.getElementById("tomeshelf-content");
    const block = el?.querySelector(sel);
    if (!el || !block) return false;
    const box = el.getBoundingClientRect();
    const at = block.getBoundingClientRect();
    return at.right > box.left + 1 && at.left < box.right - 1;
  }, selector);
}

async function importToc(page: Page) {
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "toc.epub"));
  await expect(page.getByRole("status")).toHaveText(
    "Imported A Hand-Made Book With Contents.",
  );
}

async function importReader(page: Page) {
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "reader.epub"));
  await expect(page.getByRole("status")).toHaveText(
    "Imported A Hand-Made Reading Book.",
  );
}

test("pages layout at one-page width: turning a spread saves the visible block", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 420, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;
  expect(saved).toMatch(/^\[data-tomeshelf-block="\d+"\]$/);
  expect(await blockOnScreen(page, saved)).toBe(true);
});

test("an anchor on the right page of a spread restores to that spread", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);

  // Pick a block that sits on the right half after a turn, store it, restore.
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await page.waitForTimeout(300);
  const right = await page.evaluate(() => {
    const el = document.getElementById("tomeshelf-content");
    if (!(el instanceof HTMLElement)) return null;
    const box = el.getBoundingClientRect();
    const mid = box.left + box.width / 2;
    for (const block of el.querySelectorAll("[data-tomeshelf-block]")) {
      const at = block.getBoundingClientRect();
      if (at.left >= mid && at.left < box.right && at.top < box.bottom) {
        return {
          n: block.getAttribute("data-tomeshelf-block"),
          text: (block.textContent ?? "").trim().slice(0, 32),
        };
      }
    }
    return null;
  });
  expect(right?.n).toBeTruthy();
  const rightN = right?.n ?? "";
  const rightText = right?.text ?? "";
  const sel = `[data-tomeshelf-block="${rightN}"]`;
  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-right",
      sequence: 1,
      href: "OEBPS/text/book.xhtml",
      locations: {
        progression: 0.2,
        cssSelector: sel,
        characterOffset: 0,
      },
      text: { before: "", highlight: rightText, after: "" },
    },
  });

  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect.poll(() => blockOnScreen(page, sel)).toBe(true);
  const onRight = await page.evaluate((selector) => {
    const el = document.getElementById("tomeshelf-content");
    const block = el?.querySelector(selector);
    if (!el || !block) return false;
    const box = el.getBoundingClientRect();
    return block.getBoundingClientRect().left >= box.left + box.width / 2 - 2;
  }, sel);
  expect(onRight).toBe(true);
});

test("a nested p in an li is the saved and restored block", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);

  const nestedN = await page.evaluate(() => {
    const p = [...document.querySelectorAll("#tomeshelf-content p")].find(
      (el) => (el.textContent ?? "").includes("Nested two paragraph"),
    );
    if (!(p instanceof HTMLElement)) return null;
    p.scrollIntoView({ block: "start" });
    return p.getAttribute("data-tomeshelf-block");
  });
  expect(nestedN).not.toBeNull();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const nested = puts.at(-1)?.postDataJSON() as {
    locations: { cssSelector?: string };
    text?: { highlight?: string };
  };
  expect(nested.text?.highlight).toMatch(/Nested two/);
  expect(nested.locations.cssSelector).toBe(
    `[data-tomeshelf-block="${nestedN}"]`,
  );

  await page.waitForTimeout(700);
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(() =>
      page.evaluate((n) => {
        const block = document.querySelector(`[data-tomeshelf-block="${n}"]`);
        if (!block) return false;
        const box = block.getBoundingClientRect();
        return box.bottom > 0 && box.top < window.innerHeight;
      }, nestedN),
    )
    .toBe(true);
  await expect(page.getByText("Nested two paragraph")).toBeInViewport();
});

test("scroll layout: text outside any numbered block stores no block", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() => {
    const d = [...document.querySelectorAll("#tomeshelf-content div")].find(
      (el) => (el.textContent ?? "").trim() === "A loose div",
    );
    d?.scrollIntoView({ block: "start" });
  });
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const loose = puts.at(-1)?.postDataJSON() as {
    locations: { cssSelector?: string };
    text?: { highlight?: string };
  };
  expect(loose.locations.cssSelector).toBeUndefined();
  expect(loose.text?.highlight).toMatch(/loose div/i);
});

test("pages layout: a progression-only position restores on an odd-page document", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  // Walk to the last spreads so the document's odd page count has been
  // extended; then save and restore with progression alone.
  for (let i = 0; i < 8; i++) {
    const end = await page.evaluate(() => {
      const el = document.getElementById("tomeshelf-content");
      if (!(el instanceof HTMLElement)) return true;
      return el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    });
    if (end) break;
    await page
      .getByRole("navigation", { name: "Reading order" })
      .getByRole("button", { name: "Next" })
      .click();
    await page.waitForTimeout(100);
  }
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const late = puts.at(-1)?.postDataJSON() as {
    href: string;
    locations: { progression: number };
  };
  const progression = late.locations.progression;
  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-prog",
      sequence: 99,
      href: late.href,
      locations: { progression },
    },
  });
  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        if (!(el instanceof HTMLElement)) return -1;
        const range = el.scrollWidth - el.clientWidth;
        return range <= 0 ? 1 : el.scrollLeft / range;
      }),
    )
    .toBeCloseTo(progression, 1);
});

test("a contents jump protects resume through fragment Back and Forward", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importToc(page);
  await page
    .getByRole("link", { name: /A Hand-Made Book With Contents/ })
    .click();
  await expect(article(page)).toContainText("CHAPTER I.");
  const id = new URL(page.url()).pathname.split("/")[2];
  const puts = positionPuts(page);

  const resume = `/api/books/${id}/position`;
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => puts.length).toBe(1);
  const saved = await (await page.request.get(resume)).json();
  await page.getByRole("button", { name: "Contents" }).dispatchEvent("click");
  await page.getByRole("link", { name: "Chapter III" }).click();
  await expect(page).toHaveURL(/#chapter-3$/);
  const target = article(page).locator("#chapter-3");
  await expect(target).toBeInViewport();
  const back = page.getByRole("button", { name: "Return to reading position" });
  await expect(back).toBeVisible();
  await page.goBack();
  await expect(target).not.toBeInViewport();
  await expect(back).toBeVisible();
  await page.goForward();
  await expect(target).toBeInViewport();
  await expect(back).toBeVisible();
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page
    .getByRole("link", { name: /A Hand-Made Book With Contents/ })
    .click();
  await expect(target).not.toBeInViewport();
  expect(puts).toHaveLength(1);
  expect(await (await page.request.get(resume)).json()).toEqual(saved);
});

test("an in-book link protects resume and Return restores its document", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importReader(page);
  await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
  await expect(article(page)).toContainText("Document One");
  const id = new URL(page.url()).pathname.split("/")[2];
  const puts = positionPuts(page);
  await article(page).locator("a#to-two").click();
  await expect(page).toHaveURL(
    new RegExp(`/books/${id}/read/2#second-target$`),
  );
  await expect(article(page).locator("#second-target")).toBeInViewport();
  await page
    .getByRole("button", { name: "Return to reading position" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("Document One");
  await expect
    .poll(() => historyEntries(page, id))
    .toMatchObject([
      {
        source: "jump-arrival",
        locator: {
          href: "OEBPS/text/two.xhtml",
          locations: {
            cssSelector: '[data-tomeshelf-block="82"]',
            characterOffset: 0,
          },
        },
      },
      {
        source: "jump-departure",
        locator: {
          href: "OEBPS/text/one.xhtml",
          locations: {
            cssSelector: '[data-tomeshelf-block="1"]',
            characterOffset: 0,
          },
        },
      },
    ]);
  expect(puts).toHaveLength(0);
});

for (const failure of ["missing fragment", "failed document"] as const) {
  test(`a ${failure} restores the departure without saving an arrival`, async ({
    page,
  }) => {
    await setUp(page, "scroll");
    await importReader(page);
    await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
    const id = new URL(page.url()).pathname.split("/")[2];
    const puts = positionPuts(page);
    await article(page).waitFor();
    await page.evaluate(() => window.scrollTo(0, 400));
    await expect.poll(() => puts.length).toBe(1);
    const link = article(page).locator("#to-local");
    await link.dispatchEvent("click");
    await expect(page).toHaveURL(/#local-target$/);
    const departure = page.url();
    const anchor = article(page).locator("#local-target");
    await expect(anchor).toBeInViewport();
    // Move away from the addressed fragment so restoring just the URL
    // would put the reader at the wrong location.
    const before = await page.evaluate(() => {
      window.scrollBy(0, 600);
      return window.scrollY;
    });
    await settleFrames(page);
    const href = new URL(departure);
    if (failure === "missing fragment") {
      href.hash = "missing";
    } else {
      await page.route("**/package/**/two.xhtml", (route) =>
        route.fulfill({ status: 500 }),
      );
      href.pathname = href.pathname.replace(/1$/, "2");
      href.hash = "second-target";
    }
    const attempted = page.waitForURL(href.href);
    // Follow a changed fixture link from the actual viewing position.
    await link.evaluate((el, href) => {
      el.setAttribute("href", href);
      (el as HTMLElement).click();
    }, href.pathname + href.hash);
    await attempted;
    await expect(page).toHaveURL(departure);
    await expect(article(page)).toContainText("Document One");
    await expect
      .poll(() => page.evaluate((y) => Math.abs(window.scrollY - y), before))
      .toBeLessThan(50);
    await page.waitForTimeout(650);
    expect(puts).toHaveLength(1);
    expect(
      (await historyEntries(page, id)).map(
        (entry: { source: string }) => entry.source,
      ),
    ).toEqual(["scroll", "jump-arrival", "scroll"]);
  });
}

for (const outcome of ["unresolved", "failed", "superseded"] as const) {
  test(`Return preserves temporary navigation when ${outcome}`, async ({
    page,
  }) => {
    await setUp(page, "scroll");
    await importReader(page);
    const link = page.getByRole("link", { name: /A Hand-Made Reading Book/ });
    const id = (await link.getAttribute("href"))?.split("/")[2];
    const first = `/books/${id}/read/1`;
    const puts = positionPuts(page);
    const { readingOrder } = await (
      await page.request.get(`/api/books/${id}/manifest`)
    ).json();
    const { href } = readingOrder[outcome === "unresolved" ? 0 : 2];
    await page.route("**/position", (route) =>
      route.fulfill({ json: { href, locations: {} } }),
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/package/**/three.xhtml", async (route) => {
      if (outcome === "superseded") {
        await held;
        return route.continue();
      }
      await route.fulfill({ status: 503 });
    });
    await page.goto(first);
    await article(page).locator("#to-local").click();
    await expect(page).toHaveURL(/#local-target$/);
    const back = page.getByRole("button", {
      name: "Return to reading position",
    });
    await back.click();
    if (outcome === "superseded") {
      try {
        await expect(page).toHaveURL(/\/read\/3$/);
        await page.goBack();
      } finally {
        release();
      }
    }
    await expect(page).toHaveURL(/#local-target$/);
    await expect(article(page).locator("#local-target")).toBeInViewport();
    await expect(back).toBeVisible();
    expect(puts).toHaveLength(0);
  });
}

test("Contents at the current URL enters temporary mode only if placement changes", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importToc(page);
  await page
    .getByRole("link", { name: /A Hand-Made Book With Contents/ })
    .click();
  await expect(article(page)).toContainText("CHAPTER I.");
  const puts = positionPuts(page);
  const chooseCurrent = async () => {
    await page.getByRole("button", { name: "Contents" }).dispatchEvent("click");
    await page.getByRole("link", { name: "The Book" }).click();
  };
  const back = page.getByRole("button", { name: "Return to reading position" });
  await chooseCurrent();
  await expect(back).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect.poll(() => puts.length).toBe(1);
  await chooseCurrent();
  await expect(back).toBeVisible();
  await expect(article(page).locator("#chapter-1")).toBeInViewport();
  await back.click();
  await expect(back).toHaveCount(0);
  await expect(article(page).locator("#chapter-1")).not.toBeInViewport();
  expect(puts).toHaveLength(1);
});

test("reload then move stores a fresh tab id and sequence", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.evaluate(() => window.scrollTo(0, 500));
  await expect.poll(() => puts.length).toBe(1);
  const first = puts[0]?.postDataJSON() as {
    tabId: string;
    sequence: number;
  };

  await page.reload();
  await expect(article(page)).toContainText("CHAPTER I.");
  const after = positionPuts(page);
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect.poll(() => after.length).toBeGreaterThan(0);
  const second = after.at(-1)?.postDataJSON() as {
    tabId: string;
    sequence: number;
  };
  expect(second.tabId).not.toBe(first.tabId);
  expect(second.sequence).toBeGreaterThanOrEqual(1);
});

test("fresh context resumes in pages layout at the stored text", async ({
  page,
  browser,
  server,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;

  const other = await browser.newContext({
    baseURL: server.url,
    storageState: await page.context().storageState(),
  });
  const fresh = await other.newPage();
  await fresh.setViewportSize({ width: 1280, height: 800 });
  await fresh.goto("/");
  await fresh.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(fresh).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect.poll(() => blockOnScreen(fresh, saved)).toBe(true);
  await other.close();
});

test("pages layout: restore falls back when the quote then the block are missing", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-pages",
      sequence: 1,
      href: "OEBPS/text/book.xhtml",
      locations: {
        progression: 0.15,
        cssSelector: '[data-tomeshelf-block="3"]',
        characterOffset: 0,
      },
      text: {
        before: "",
        highlight: "no-such-quote-anywhere-in-the-book",
        after: "",
      },
    },
  });
  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(() => blockOnScreen(page, '[data-tomeshelf-block="3"]'))
    .toBe(true);

  await page.request.put(`/api/books/${id}/position`, {
    data: {
      tabId: "e2e-pages",
      sequence: 2,
      href: "OEBPS/text/book.xhtml",
      locations: {
        progression: 0.4,
        cssSelector: '[data-tomeshelf-block="999"]',
        characterOffset: 0,
      },
    },
  });
  await page.goto(`/books/${id}/read`);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        if (!(el instanceof HTMLElement)) return 0;
        const range = el.scrollWidth - el.clientWidth;
        return range <= 0 ? 1 : el.scrollLeft / range;
      }),
    )
    .toBeGreaterThan(0.2);
});

test("a position saved at two pages restores at a larger font size", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;

  await saveSettings(page, { fontSize: 24 });
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect.poll(() => blockOnScreen(page, saved)).toBe(true);
});

test("a pages position restores the same text after switching to scroll and back", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  await page.waitForTimeout(700);
  const saved = puts.at(-1)?.postDataJSON() as {
    locations: { cssSelector?: string };
    text?: { highlight?: string };
  };
  const sel = saved.locations.cssSelector ?? "";
  expect(sel).toMatch(/^\[data-tomeshelf-block="\d+"\]$/);
  const quote = (saved.text?.highlight ?? "").slice(0, 24);

  // Leave and resume in scroll so restore runs after settings settle.
  await saveSettings(page, { layout: "scroll" });
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect
    .poll(() =>
      page.evaluate((s) => {
        const block = document.querySelector(s);
        if (!block) return false;
        const box = block.getBoundingClientRect();
        return box.bottom > 0 && box.top < window.innerHeight;
      }, sel),
    )
    .toBe(true);
  if (quote) {
    await expect(article(page)).toContainText(quote);
  }

  await saveSettings(page, { layout: "pages" });
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect.poll(() => blockOnScreen(page, sel)).toBe(true);
});

test("scroll layout: end of a long document and a short document save nothing after restore", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);

  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  await page.waitForTimeout(700);

  await page.goto("/");
  const afterLong = positionPuts(page);
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(100);
  await page.waitForTimeout(1000);
  expect(afterLong).toHaveLength(0);

  // Short notes document that fits the viewport.
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("A short note");
  const shortPuts = positionPuts(page);
  await page.waitForTimeout(1000);
  // Arrival saved the short document; restoring it later must not re-save.
  expect(shortPuts.length).toBeGreaterThan(0);
  await page.waitForTimeout(700);
  await page.goto("/");
  const afterShort = positionPuts(page);
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await page.waitForTimeout(1000);
  expect(afterShort).toHaveLength(0);
});

test("a document address replaces the older view; reload and contents stay put", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importToc(page);
  await page
    .getByRole("link", { name: /A Hand-Made Book With Contents/ })
    .click();
  await expect(article(page)).toContainText("CHAPTER I.");
  const id = new URL(page.url()).pathname.split("/")[2];
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  await page.waitForTimeout(700);

  await page.goto(`/books/${id}/read/1`);
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        return el instanceof HTMLElement ? el.scrollLeft : -1;
      }),
    )
    .toBe(0);

  await page.reload();
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        return el instanceof HTMLElement ? el.scrollLeft : -1;
      }),
    )
    .toBe(0);

  await page.getByRole("button", { name: "Contents" }).click();
  await page
    .getByRole("navigation", { name: "Table of contents" })
    .getByRole("link", { name: "Chapter I", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1#chapter-1$`));
  // The contents entry opens its target as the spread start, at the top
  // left of the first page (ADR-0010), not at the stored position.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        const target = document.getElementById("chapter-1");
        if (!el || !target) return null;
        const a = el.getBoundingClientRect();
        const t = target.getBoundingClientRect();
        return [Math.round(t.left - a.left), Math.round(t.top - a.top)];
      }),
    )
    .toEqual([0, 0]);
});

test("a cached forward transition sends queued departure saves before the arrival", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importReader(page);
  await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
  const next = page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" });
  await next.evaluate((el) => (el as HTMLElement).click());
  await expect(article(page)).toContainText("Document Two");
  await page.goBack();
  await expect(article(page)).toContainText("Document One");
  await page.getByRole("button", { name: "Continue reading here" }).click();
  await page.waitForTimeout(650);

  const puts = positionPuts(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/position", async (route) => {
    if (route.request().method() === "PUT" && puts.length === 1) await held;
    await route.continue();
  });
  try {
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => puts.length).toBe(1);
    await page.evaluate(() => window.scrollTo(0, 1800));
    await settleFrames(page);
    await next.evaluate((el) => (el as HTMLElement).click());
    await expect(article(page)).toContainText("Document Two");
    expect(puts).toHaveLength(1);
  } finally {
    release();
  }
  await expect
    .poll(() => puts.map(positionHref))
    .toEqual([
      expect.stringMatching(/one\.xhtml$/),
      expect.stringMatching(/one\.xhtml$/),
      expect.stringMatching(/two\.xhtml$/),
    ]);
  const [first, departure, arrival] = puts.map((req) => req.postDataJSON());
  expect(departure.locations.progression).toBeGreaterThan(
    first.locations.progression,
  );
  expect(arrival.locations.progression).toBe(0);
});

test("clicking the current fragment then changing layout does not save", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importReader(page);
  await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
  const id = new URL(page.url()).pathname.split("/")[2];
  await page.goto(`/books/${id}/read/2#second-target`);
  await expect(article(page)).toContainText("Document Two");
  await page.waitForTimeout(600);
  await article(page).evaluate((el) => {
    const link = document.createElement("a");
    link.setAttribute("href", "#second-target");
    link.textContent = "Current fragment";
    el.querySelector("#second-target")?.append(link);
  });
  const puts = positionPuts(page);
  await article(page).getByRole("link", { name: "Current fragment" }).click();
  await page.waitForTimeout(700);
  expect(puts).toHaveLength(0);
  // Playwright scrolls a control into view before acting on it. The window
  // is scrolled down to #second-target and the layout is still scroll, so
  // that scroll is a reading move that saves the document's top. Dispatch
  // the Settings click and force the radio to keep the window where it is.
  await page.getByRole("button", { name: "Settings" }).dispatchEvent("click");
  await page
    .getByRole("radio", { name: "Pages", exact: true })
    .check({ force: true });
  await page.waitForTimeout(900);
  expect(puts).toHaveLength(0);
});

test("Back after an ordinary save protects resume through a forward turn", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  const order = page.getByRole("navigation", { name: "Reading order" });
  const returnToResume = page.getByRole("button", {
    name: "Return to reading position",
  });
  await order.getByRole("link", { name: "Next" }).click();
  await expect.poll(() => puts.length).toBe(1);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(returnToResume).toBeVisible();
  await order.getByRole("link", { name: "Next" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(returnToResume).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  expect(puts).toHaveLength(1);
  await page.getByRole("button", { name: "Continue reading here" }).click();
  await expect.poll(() => puts.length).toBe(2);
  await expect(returnToResume).toHaveCount(0);
});

test("Pages returns from page 28 to 30 and explicitly promotes page 28", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await setUp(page);
  await saveSettings(page, { fontSize: 26, repeatedLines: 0 });
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  const turn = (name: string) => page.getByRole("button", { name }).click();
  const pageNumber = page.getByRole("progressbar", {
    name: "Estimated reading progress",
  });
  for (let n = 1; n < 50; n++) {
    if ((await pageNumber.getAttribute("value")) === "30") break;
    await turn("Next");
    await settleFrames(page);
  }
  await expect(pageNumber).toHaveAttribute("value", "30");
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const position = `/api/books/${id}/position`;
  const resume = await (await page.request.get(position)).json();
  const count = puts.length;
  const review = async () => {
    await turn("Previous");
    await turn("Previous");
    await expect(pageNumber).toHaveAttribute("value", "28");
  };
  await review();
  const page28 = await article(page).evaluate((el) => el.scrollLeft);
  await turn("Return to reading position");
  await expect(pageNumber).toHaveAttribute("value", "30");
  expect(await (await page.request.get(position)).json()).toEqual(resume);
  await review();
  await turn("Continue reading here");
  await expect.poll(() => puts.length).toBe(count + 1);
  expect(puts.at(-1)?.postDataJSON().locations.progression).toBeLessThan(
    resume.locations.progression,
  );
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  expect(puts).toHaveLength(count + 1);
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBe(page28);
});

test("Back/Forward into a document address never restores", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON() as {
    locations: { progression: number };
  };
  expect(saved.locations.progression).toBeGreaterThan(0);

  await page.goto(`/books/${id}/read/1`);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        return el instanceof HTMLElement ? el.scrollLeft : -1;
      }),
    )
    .toBe(0);
  await page.goto(`/books/${id}/read/2`);
  await expect(article(page)).toContainText("Notes");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  // A restore would advance scrollLeft to the stored progression (> 0).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.getElementById("tomeshelf-content");
        return el instanceof HTMLElement ? el.scrollLeft : -1;
      }),
    )
    .toBe(0);
});

test("a stored href outside the reading order opens document 1 at its start", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  // The server rejects a PUT with an href outside the reading order; a
  // position whose href later leaves the order is served as a GET body.
  await page.route(/\/api\/books\/[^/]+\/position$/, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        href: "OEBPS/text/gone.xhtml",
        locations: { progression: 0.9 },
        text: { before: "", highlight: "nowhere", after: "" },
      }),
    });
  });
  await page.goto(`/books/${id}/read`);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect.poll(async () => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a position saved at two pages restores after a font change", async ({
  page,
}) => {
  await setUp(page, "pages");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON().locations.cssSelector as string;

  await saveSettings(page, { font: "literata" });
  await page.goto("/");
  await page.getByRole("link", { name: new RegExp(chapters) }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect.poll(() => blockOnScreen(page, saved)).toBe(true);
});

test("an image-only odd-page document saves and restores its last spread", async ({
  page,
}) => {
  await setUp(page, "pages");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "image-only.epub"));
  await page.getByRole("link", { name: /A Hand-Made Image Book/ }).click();
  await expect(article(page).locator("img")).toHaveCount(5);
  const imagePages = await article(page)
    .locator("img")
    .evaluateAll((images) =>
      images.map((image) => Math.round((image as HTMLElement).offsetLeft)),
    );
  expect(new Set(imagePages).size).toBe(5);
  const id = new URL(page.url()).pathname.split("/")[2];
  const puts = positionPuts(page);
  const next = page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" });
  await next.click();
  await next.click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  const saved = puts.at(-1)?.postDataJSON() as {
    locations: { progression: number };
    text?: unknown;
  };
  expect(saved.locations.progression).toBeGreaterThan(0);
  expect(saved.text).toBeUndefined();
  await page.goto(`/books/${id}/read`);
  await expect(article(page).locator("img")).toHaveCount(5);
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
});

async function signOutFromHeader(page: Page) {
  await page.getByRole("button", { name: "reader", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
}

async function signInAndResume(page: Page, scrollLeft: number) {
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByLabel("Username").fill("reader");
  await page.getByLabel("Password").fill("reader password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await openFromLibrary(page);
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBe(scrollLeft);
}

test("sign-out flushes a position still in its debounce and resumes there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setUp(page);
  await importChapters(page);
  await openFromLibrary(page);
  const puts = positionPuts(page);
  const order: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().endsWith("/position"))
      order.push("save");
    if (req.method() === "DELETE" && req.url().endsWith("/api/session"))
      order.push("signout");
  });
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  const moved = await article(page).evaluate((el) => el.scrollLeft);
  expect(moved).toBeGreaterThan(0);
  expect(puts).toHaveLength(0);
  await signOutFromHeader(page);
  await expect(page).toHaveURL(/\/signin$/);
  expect(order).toEqual(["save", "signout"]);
  await signInAndResume(page, moved);
});

for (const outcome of ["success", "failure", "newer after failure"] as const) {
  test(`sign-out waits for a held position: ${outcome}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setUp(page);
    await importChapters(page);
    await openFromLibrary(page);
    const puts = positionPuts(page);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const events: string[] = [];
    await page.route("**/api/books/*/position", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      calls++;
      events.push("save");
      if (calls === 1) {
        await held;
        if (outcome !== "success") return route.fulfill({ status: 500 });
      }
      await route.continue();
    });
    page.on("request", (req) => {
      if (req.method() === "DELETE" && req.url().endsWith("/api/session"))
        events.push("signout");
    });
    const next = page
      .getByRole("navigation", { name: "Reading order" })
      .getByRole("button", { name: "Next" });
    await next.click();
    await expect.poll(() => puts.length).toBe(1);
    if (outcome === "newer after failure") await next.click();
    const moved = await article(page).evaluate((el) => el.scrollLeft);
    expect(moved).toBeGreaterThan(0);
    await signOutFromHeader(page);
    // Longer than the debounce: deleting a session must wait for the held PUT.
    await page.waitForTimeout(600);
    expect(events).toEqual(["save"]);
    release();
    await expect(page).toHaveURL(/\/signin$/);
    if (outcome === "newer after failure") {
      expect(events).toEqual(["save", "save", "signout"]);
      expect(puts[1].postDataJSON().locations.progression).toBeGreaterThan(
        puts[0].postDataJSON().locations.progression,
      );
    } else {
      expect(events).toEqual(["save", "signout"]);
    }
    if (outcome !== "failure") await signInAndResume(page, moved);
  });
}

// chapters.epub repeats one sentence within a paragraph, so the quote is
// resolved by progression. The marker pushes the spread start's line into
// the next column, so each occurrence is measured where restoring it would
// scroll (ADR-0005 Quote), not where it sits without a marker.
test("a repeated quote resumes at the spread start Next showed", async ({
  page,
}) => {
  await setUp(page);
  await importChapters(page);
  const id = await openFromLibrary(page);
  for (const [font, fontSize, width] of [
    ["default", 16, 1280],
    ["default", 20, 1180],
    ["charter", 20, 1080],
  ] as const) {
    await saveSettings(page, { font, fontSize });
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/books/${id}/read/1`);
    await expect(article(page)).toContainText("CHAPTER I.");
    const promote = page.getByRole("button", { name: "Continue reading here" });
    if (await promote.isVisible()) await promote.click();
    const puts = positionPuts(page);
    await page
      .getByRole("navigation", { name: "Reading order" })
      .getByRole("button", { name: "Next" })
      .click();
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    const moved = await article(page).evaluate((el) => el.scrollLeft);
    expect(moved, `${font} ${fontSize} ${width}`).toBeGreaterThan(0);
    await page.goto(`/books/${id}/read`);
    await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
    await expect
      .poll(() => article(page).evaluate((el) => el.scrollLeft), {
        message: `${font} ${fontSize} ${width}`,
      })
      .toBe(moved);
  }
});

async function beginLocate(page: Page) {
  await expect(article(page)).toHaveAttribute("data-tomeshelf-locate", "1");
  const begin = () =>
    article(page).evaluate((el) => {
      let ack: object | null = null;
      const receive = (event: Event) => {
        ack = (event as CustomEvent).detail;
      };
      el.addEventListener("tomeshelf:locate-ack", receive);
      el.dispatchEvent(
        new CustomEvent("tomeshelf:locate-begin", {
          detail: {
            requestId: crypto.randomUUID(),
            render: Number(el.getAttribute("data-tomeshelf-render")),
          },
        }),
      );
      el.removeEventListener("tomeshelf:locate-ack", receive);
      return ack;
    });
  const result: { ack?: object } = {};
  await expect
    .poll(async () => (result.ack = (await begin()) ?? undefined))
    .toBeDefined();
  if (!result.ack) throw new Error("Locate begin was not acknowledged");
  return result.ack;
}

function finishLocate(
  page: Page,
  action: "complete" | "cancel",
  detail: object,
) {
  return article(page).evaluate(
    (el, { action, detail }) =>
      el.dispatchEvent(
        new CustomEvent(`tomeshelf:locate-${action}`, { detail }),
      ),
    { action, detail },
  );
}

async function firstCharacterBox(
  block: import("@playwright/test").Locator,
): Promise<{ top: number; bottom: number; left: number; right: number }> {
  return block.evaluate((block) => {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode();
    if (!text) throw new Error("Expected a text character");
    const range = new Range();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    return range.getBoundingClientRect().toJSON();
  });
}

for (const layout of ["pages", "scroll"] as const) {
  test(`extension Locate commits a settled temporary position in ${layout}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 640 });
    await setUp(page, layout);
    await importChapters(page);
    const link = page.getByRole("link", { name: new RegExp(chapters) });
    const id = (await link.getAttribute("href"))?.split("/")[2] ?? "";
    const position = `/api/books/${id}/position`;
    await saveResumeFixture(page, id, "OEBPS/text/book.xhtml", 0);
    const resume = await (await page.request.get(position)).json();
    await openFromLibrary(page);
    const puts = positionPuts(page);
    const ack = await beginLocate(page);
    const target = article(page).locator('[data-tomeshelf-block="16"]');
    await expect(target).toHaveText("CHAPTER III.");
    await target.evaluate((el) =>
      el.scrollIntoView({ block: "start", inline: "start" }),
    );
    // Let ordinary scroll capture, delayed pages alignment and resume debounce elapse.
    await page.waitForTimeout(750);
    expect(await historyEntries(page, id)).toEqual([]);
    expect(puts).toHaveLength(0);
    const complete = (block: number, offset: number) =>
      finishLocate(page, "complete", { ...ack, block, offset });
    const checkMark = async (selector: string) => {
      const mark = page.locator("[data-tomeshelf-reading-mark]");
      await expect(mark.locator("polygon")).toHaveCSS("fill", "none");
      await expect
        .poll(async () => {
          const line = await firstCharacterBox(article(page).locator(selector));
          const arrow = await mark.boundingBox();
          const middle = arrow ? arrow.y + arrow.height / 2 : -1;
          return middle >= line.top && middle <= line.bottom;
        })
        .toBe(true);
    };
    await complete(16, 0);
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    const anchor = {
      cssSelector: '[data-tomeshelf-block="16"]',
      characterOffset: 0,
    };
    const selected =
      layout === "pages" ? { clicked: anchor } : { locations: anchor };
    await expect
      .poll(() => historyEntries(page, id))
      .toMatchObject([
        {
          source: "jump-arrival",
          locator: { href: "OEBPS/text/book.xhtml", ...selected },
        },
        {
          source: "jump-departure",
          locator: {
            locations: {
              cssSelector: '[data-tomeshelf-block="1"]',
              characterOffset: 0,
            },
          },
        },
      ]);
    if (layout === "pages") {
      await checkMark(anchor.cssSelector);
      const sameSpread = await beginLocate(page);
      const shown = await article(page).evaluate((el) => el.scrollLeft);
      await finishLocate(page, "complete", {
        ...sameSpread,
        block: 17,
        offset: 0,
      });
      await checkMark('[data-tomeshelf-block="17"]');
      expect(await article(page).evaluate((el) => el.scrollLeft)).toBe(shown);
      await expect
        .poll(() => historyEntries(page, id))
        .toMatchObject([
          {
            source: "jump-arrival",
            locator: {
              clicked: {
                cssSelector: '[data-tomeshelf-block="17"]',
                characterOffset: 0,
              },
            },
          },
          { source: "jump-arrival", locator: { clicked: anchor } },
          { source: "jump-departure" },
        ]);
    }

    const history = await historyEntries(page, id);
    const noOp = await beginLocate(page);
    await finishLocate(page, "complete", {
      ...noOp,
      block: layout === "pages" ? 17 : 16,
      offset: 0,
    });
    await page.reload();
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    if (layout === "pages") await checkMark('[data-tomeshelf-block="17"]');
    else
      await expect
        .poll(async () => Math.abs((await firstCharacterBox(target)).top))
        .toBeLessThan(1);
    await page.getByRole("link", { name: "My Bookshelf" }).click();
    await openFromLibrary(page);
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeHidden();
    expect(await article(page).evaluate((el) => el.scrollLeft)).toBe(0);
    expect(
      (await firstCharacterBox(article(page).locator("h1"))).top,
    ).toBeGreaterThanOrEqual(0);
    expect(await (await page.request.get(position)).json()).toEqual(resume);
    expect(puts).toHaveLength(0);
    expect(await historyEntries(page, id)).toEqual(history);
  });
}

for (const [layout, outcome] of [
  ["pages", "cancel"],
  ["pages", "invalid"],
  ["pages", "timeout"],
  ["pages", "turn"],
  ["scroll", "cancel"],
  ["scroll", "invalid"],
  ["scroll", "timeout"],
] as const) {
  test(`extension Locate leaves ${layout} in the expected place after ${outcome}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 640 });
    await setUp(page, layout);
    await importChapters(page);
    const id = await openFromLibrary(page);
    const puts = positionPuts(page);
    const ack = await beginLocate(page);
    const scroll = () =>
      layout === "pages"
        ? article(page).evaluate((el) => el.scrollLeft)
        : page.evaluate(() => window.scrollY);
    const before = await scroll();
    await article(page)
      .locator('[data-tomeshelf-block="16"]')
      .evaluate((el) => el.scrollIntoView());
    await expect.poll(scroll).toBeGreaterThan(before);
    if (outcome === "cancel" || outcome === "invalid") {
      await finishLocate(page, outcome === "cancel" ? "cancel" : "complete", {
        ...ack,
        block: 16,
        offset: 99,
      });
    }
    if (outcome === "turn") {
      const revealed = await scroll();
      await page
        .getByRole("navigation", { name: "Reading order" })
        .getByRole("button", { name: "Next" })
        .click();
      await expect.poll(() => puts.length).toBe(1);
      const afterTurn = await scroll();
      expect(afterTurn).toBeGreaterThan(revealed);
      await finishLocate(page, "cancel", ack);
      await finishLocate(page, "complete", { ...ack, block: 16, offset: 0 });
      await expect
        .poll(() => historyEntries(page, id))
        .toMatchObject([{ source: "page-turn" }]);
      expect(await scroll()).toBe(afterTurn);
    } else {
      await expect.poll(scroll, { timeout: 7000 }).toBe(before);
      // Leave time for scroll history and any debounced position save.
      await page.waitForTimeout(750);
      expect(await scroll()).toBe(before);
      expect(await historyEntries(page, id)).toEqual([]);
      expect(puts).toHaveLength(0);
    }
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeHidden();
  });
}

test("extension Locate yields to ordinary wheel scrolling", async ({
  page,
}) => {
  await setUp(page, "scroll");
  await importChapters(page);
  const id = await openFromLibrary(page);
  const puts = positionPuts(page);
  const ack = await beginLocate(page);
  await article(page)
    .locator('[data-tomeshelf-block="16"]')
    .evaluate((el) => el.scrollIntoView());
  await settleFrames(page);
  const revealed = await page.evaluate(() => window.scrollY);
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, 350);
  await expect.poll(() => puts.length).toBe(1);
  const afterWheel = await page.evaluate(() => window.scrollY);
  expect(afterWheel).toBeGreaterThan(revealed);
  await finishLocate(page, "cancel", ack);
  await finishLocate(page, "complete", { ...ack, block: 16, offset: 0 });
  await expect
    .poll(() => historyEntries(page, id))
    .toMatchObject([{ source: "scroll" }]);
  expect(await page.evaluate(() => window.scrollY)).toBe(afterWheel);
  await expect(
    page.getByText("Temporary navigation", { exact: true }),
  ).toBeHidden();
});
