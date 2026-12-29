import { expect } from "@playwright/test";
import { article, bookshelfResume, openBook, test } from "./reader-book";

const title = "A Hand-Made Reading Book";

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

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
  const openDetails = async () => {
    await shelf.click();
    await page
      .getByRole("list", { name: "All books" })
      .getByRole("link", { name: new RegExp(title) })
      .click();
    await expect(page).toHaveURL(details);
  };
  await openDetails();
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
  await openDetails();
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
  await openDetails();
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
  await bookshelfResume(page, title).click();
  await expectRestored();
  expect(await readPosition()).toEqual(saved);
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
    .filter({ hasText: "Document 1 · 42%" });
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
  await page.getByRole("link", { name: "Bookmarks", exact: true }).click();
  await expect(page.getByText("Loading bookmarks…")).toBeVisible();
  held.release();
  await expect(page.getByText("No bookmarks yet.")).toBeVisible();
  await page.route(api, (route) => route.fulfill({ status: 500 }), {
    times: 1,
  });
  await page.reload();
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
  await page.reload();
  await expect(row).toBeVisible();
  await expect(row.getByRole("link").or(row.getByRole("button"))).toHaveCount(
    0,
  );
  const other = { username: "other", password: "fixture password" };
  const otherList = deferred();
  await page.route(
    `**/api${bookmarks}?expectedAccount=${other.username}`,
    async (route) => {
      await otherList.promise;
      await route.continue();
    },
    { times: 1 },
  );
  expect(
    (await page.request.post("/api/admin/accounts", { data: other })).status(),
  ).toBe(201);
  expect(
    (await page.request.post("/api/session", { data: other })).status(),
  ).toBe(204);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByRole("button", { name: "other", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Loading bookmarks…")).toBeVisible();
  await expect(row).toHaveCount(0);
  otherList.release();
  await expect(page.getByText("No bookmarks yet.")).toBeVisible();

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
