import { expect, type Page } from "@playwright/test";
import type { Manifest } from "../src/navigator";
import {
  article,
  bookshelfBook,
  openBook,
  openBookDetails,
  openHistoryFromBookshelf,
  resumeBook,
  test,
} from "./reader-book";

const title = "A Hand-Made Reading Book";
const other = { username: "other", password: "fixture password" };
const documentTitle = "The First Voyage";

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function switchAccount(page: Page) {
  expect(
    (await page.request.post("/api/admin/accounts", { data: other })).status(),
  ).toBe(201);
  expect(
    (await page.request.post("/api/session", { data: other })).status(),
  ).toBe(204);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
}

async function titleFirstDocument(page: Page, id: string) {
  await page.route(`**/api/books/${id}/manifest`, async (route) => {
    const response = await route.fetch();
    const manifest: Manifest = await response.json();
    manifest.readingOrder[0].title = documentTitle;
    await route.fulfill({ response, json: manifest });
  });
}

test("details show catalog loading, error, and unavailable states", async ({
  page,
}) => {
  const id = await openBook(page);
  const catalog = "**/api/library/books";
  const held = deferred();
  await page.route(catalog, async (route) => {
    await held.promise;
    await route.fulfill({ status: 500 });
  });
  await page.goto(`/books/${id}`);
  await expect(page.getByText("Loading book details…")).toBeVisible();
  held.release();
  await expect(page.getByRole("alert")).toHaveText(
    "Could not load book details.",
    { timeout: 12000 },
  );

  await page.route(catalog, (route) => route.fulfill({ json: [] }));
  await page.reload();
  await expect(page.getByText("This book is unavailable.")).toBeVisible();
});

test("details show loading while retrying a failed position lookup", async ({
  page,
}) => {
  const id = await openBook(page);
  const details = `/books/${id}`;
  const position = `**/api${details}/position`;
  const locator = {
    href: "OEBPS/text/one.xhtml",
    locations: { progression: 0.42 },
  };
  const saved = page.getByText(`${documentTitle} · 42%`);
  const bookmarks = page.getByRole("link", { name: "Bookmarks", exact: true });
  const back = page.getByRole("link", { name: "Book details", exact: true });
  await page.route(position, (route) => route.fulfill({ json: locator }), {
    times: 1,
  });
  await titleFirstDocument(page, id);
  await page.goto(details);
  await expect(saved).toBeVisible();
  await bookmarks.click();
  await page.route(position, (route) => route.fulfill({ status: 500 }), {
    times: 1,
  });
  await back.click();
  await expect(
    page.getByText("Could not load the saved reading position."),
  ).toBeVisible();
  await bookmarks.click();

  const held = deferred();
  await page.route(position, async (route) => {
    await held.promise;
    await route.fulfill({ json: locator });
  });
  await back.click();
  await expect(page.getByText("Loading reading position…")).toBeVisible();
  held.release();
  await expect(saved).toBeVisible();
});

test("details hide the previous account's position during an account switch", async ({
  page,
}) => {
  const id = await openBook(page);
  const details = `/books/${id}`;
  const position = `**/api${details}/position`;
  await page.route(
    position,
    (route) =>
      route.fulfill({
        json: {
          href: "OEBPS/text/one.xhtml",
          locations: { progression: 0.42 },
        },
      }),
    { times: 1 },
  );
  await page.goto(details);
  const saved = page.getByText("Document 1 · 42%");
  const loading = page.getByText("Loading reading position…");
  await expect(saved).toBeVisible();

  await page.getByRole("link", { name: "Bookmarks", exact: true }).click();
  const previousLookup = deferred();
  await page.route(
    position,
    async (route) => {
      await previousLookup.promise;
      await route.abort();
    },
    { times: 1 },
  );
  const previousRequest = page.waitForRequest(position);
  await page.getByRole("link", { name: "Book details", exact: true }).click();
  await previousRequest;

  const identity = deferred();
  const lookup = deferred();
  await page.route(
    "**/api/me",
    async (route) => {
      await identity.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.route(position, async (route) => {
    await lookup.promise;
    await route.continue();
  });
  const nextRequest = page.waitForRequest(position, { timeout: 5000 });
  await switchAccount(page);
  await expect(loading).toBeVisible();
  await expect(saved).toHaveCount(0);
  identity.release();
  await expect(
    page.getByRole("button", { name: other.username }),
  ).toBeVisible();
  await nextRequest;
  await expect(loading).toBeVisible();
  await expect(saved).toHaveCount(0);
  lookup.release();
  previousLookup.release();
  await expect(page.getByText("No saved reading position.")).toBeVisible();
});

test("details refresh after a departing save and show the durable resume position", async ({
  page,
}) => {
  const id = await openBook(page);
  const details = `/books/${id}`;
  const position = `/api/books/${id}/position`;
  const shelf = page.getByRole("link", { name: "My Bookshelf", exact: true });
  const main = page.getByRole("main");
  const order = page.getByRole("navigation", { name: "Reading order" });
  const expectRestored = () =>
    expect
      .poll(() => article(page).evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
  await openBookDetails(page, id);
  await expect(main.getByText("No saved reading position.")).toBeVisible();
  await main.getByRole("link", { name: "Resume", exact: true }).click();
  await expect(article(page)).toContainText("Document One");
  expect((await page.request.get(position)).status()).toBe(404);

  const held = deferred();
  await page.route(`**${position}`, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await held.promise;
    await route.continue();
  });
  await order.getByRole("button", { name: "Next" }).click();
  await openBookDetails(page, id);
  await expect(main.getByText("No saved reading position.")).toBeVisible();
  const savedResponse = page.waitForResponse(
    (res) => res.url().endsWith(position) && res.request().method() === "PUT",
  );
  held.release();
  expect((await savedResponse).status()).toBe(204);
  const readPosition = async () => (await page.request.get(position)).json();
  const saved = await readPosition();
  expect(saved.locations.progression).toBeGreaterThan(0);
  const summary = `Document 1 · ${Math.round(saved.locations.progression * 100)}%`;
  await expect(main.getByText(summary, { exact: true })).toBeVisible();

  await main.getByRole("link", { name: "Resume", exact: true }).click();
  await expectRestored();
  await order.getByRole("button", { name: "Previous" }).click();
  await expect(
    page.getByRole("button", { name: "Return to reading position" }),
  ).toBeVisible();
  await openBookDetails(page, id);
  await expect(main.getByText(summary, { exact: true })).toBeVisible();
  for (const [name, path] of collections) {
    await main.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(`${details}/${path}`);
    await expect(
      main.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    expect(await readPosition()).toEqual(saved);
    await page.goBack();
  }
  await main.getByRole("link", { name: "Resume", exact: true }).click();
  await expectRestored();
  await shelf.click();
  await resumeBook(page, bookshelfBook(page, title));
  await expectRestored();
  expect(await readPosition()).toEqual(saved);
});

test("Location history refreshes after a queued reader move finishes saving", async ({
  page,
}) => {
  const id = await openBook(page);
  const history = `/books/${id}/history`;
  const held = deferred();
  await page.route(`**/api${history}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await held.promise;
    await route.continue();
  });
  const append = page.waitForRequest(
    (req) => req.url().endsWith(`/api${history}`) && req.method() === "POST",
  );
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("button", { name: "Next" })
    .click();
  await append;
  await openHistoryFromBookshelf(page, id);
  await expect(article(page)).toHaveCount(0);
  await expect(page.getByText("No locations yet.")).toBeVisible();
  held.release();
  const row = page.getByRole("button", { name: /\bDocument 1\b/ });
  await expect(row.getByText("Page turn", { exact: true })).toBeVisible();
});

const collections = [
  ["Bookmarks", "bookmarks", "privateBookmarks"],
  ["Excerpts", "excerpts", "privateExcerpts"],
  ["Location history", "history", "privateHistory"],
] as const;

test("bookmarks show collection states and isolate accounts", async ({
  page,
}) => {
  const id = await openBook(page);
  const details = `/books/${id}`;
  const bookmarks = `${details}/bookmarks`;
  const api = `**/api${bookmarks}?*`;
  const row = page
    .getByRole("listitem")
    .filter({ hasText: `${documentTitle} · 42%` });
  const openBookmarks = page.getByRole("link", {
    name: "Bookmarks",
    exact: true,
  });
  const back = page.getByRole("link", { name: "Book details", exact: true });
  const loading = page.getByText("Loading bookmarks…");
  await titleFirstDocument(page, id);
  const held = deferred();
  await page.route(
    api,
    async (route) => {
      await held.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.goto(details);
  await openBookmarks.click();
  await expect(loading).toBeVisible();
  held.release();
  await expect(page.getByText("No bookmarks yet.")).toBeVisible();
  await back.click();
  await page.route(api, (route) => route.fulfill({ status: 500 }), {
    times: 1,
  });
  await openBookmarks.click();
  await expect(page.getByText("Could not load bookmarks.")).toBeVisible();
  expect(
    (
      await page.request.post(`/api${bookmarks}`, {
        data: {
          expectedAccount: "reader",
          requestId: "book-details-test",
          locator: {
            href: "OEBPS/text/one.xhtml",
            locations: { progression: 0.42 },
          },
        },
      })
    ).status(),
  ).toBe(200);
  await back.click();
  const recovery = deferred();
  await page.route(
    api,
    async (route) => {
      await recovery.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await openBookmarks.click();
  await expect(loading).toBeVisible();
  recovery.release();
  await expect(row).toBeVisible();
  await expect(row.getByRole("link").or(row.getByRole("button"))).toHaveCount(
    0,
  );
  const otherList = deferred();
  await page.route(
    `**/api${bookmarks}?expectedAccount=${other.username}`,
    async (route) => {
      await otherList.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await switchAccount(page);
  await expect(
    page.getByRole("button", { name: "other", exact: true }),
  ).toBeVisible();
  await expect(loading).toBeVisible();
  await expect(row).toHaveCount(0);
  otherList.release();
  await expect(page.getByText("No bookmarks yet.")).toBeVisible();

  await back.click();
  await page.route(api, (route) => route.fulfill({ status: 404 }), {
    times: 1,
  });
  await openBookmarks.click();
  await expect(page.getByText("Bookmarks are unavailable.")).toBeVisible();

  for (const [name, , capability] of collections) {
    await page.route(
      "**/api/me",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), [capability]: false },
        });
      },
      { times: 1 },
    );
    await page.goto(details);
    for (const [label] of collections) {
      await expect(
        page.getByRole("link", { name: label, exact: true }),
      ).toHaveCount(label === name ? 0 : 1);
    }
  }
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), privateBookmarks: false },
    });
  });
  await page.goto(bookmarks);
  await expect(page.getByText("Bookmarks are unavailable.")).toBeVisible();
});
