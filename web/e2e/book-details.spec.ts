import { expect } from "@playwright/test";
import { article, bookshelfResume, openBook, test } from "./reader-book";

const title = "A Hand-Made Reading Book";

test("details refresh after a departing save and show the durable resume position", async ({
  page,
}) => {
  const id = await openBook(page);
  const details = `/books/${id}`;
  const position = `/api/books/${id}/position`;
  const shelf = page.getByRole("link", { name: "My Bookshelf", exact: true });
  const main = page.getByRole("main");
  const order = page.getByRole("navigation", { name: "Reading order" });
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

  const held = Promise.withResolvers<void>();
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
  held.resolve();
  expect((await savedResponse).status()).toBe(204);
  const readPosition = async () => (await page.request.get(position)).json();
  const saved = await readPosition();
  expect(saved.locations.progression).toBeGreaterThan(0);
  const summary = `Document 1 · ${Math.round(saved.locations.progression * 100)}%`;
  await expect(main.getByText(summary, { exact: true })).toBeVisible();

  await main.getByRole("link", { name: "Resume", exact: true }).click();
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  await order.getByRole("button", { name: "Previous" }).click();
  await expect(
    page.getByRole("button", { name: "Return to reading position" }),
  ).toBeVisible();
  await openDetails();
  await expect(main.getByText(summary, { exact: true })).toBeVisible();
  expect(await readPosition()).toEqual(saved);
  await shelf.click();
  await bookshelfResume(page, title).click();
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  expect(await readPosition()).toEqual(saved);
});
