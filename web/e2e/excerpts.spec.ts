import { expect, type Page } from "@playwright/test";
import { article, openBook, test } from "./reader-book";

const sample = "A 😀 book with inline text.";

async function selectExcerpt(page: Page, selector: string) {
  await article(page)
    .locator(selector)
    .evaluate((element) => {
      const selection = window.getSelection();
      const { firstChild, lastChild } = element;
      if (!selection || !(firstChild instanceof Text) || !(lastChild instanceof Text))
        throw new Error("Expected selectable text");
      selection.setBaseAndExtent(lastChild, lastChild.length, firstChild, 0);
    });
}

async function addSelectionFixture(page: Page) {
  await page.route("**/package/OEBPS/text/one.xhtml", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace(
        "</h1>",
        '</h1><p id="sample">A 😀 <em>book</em> with inline text.</p><pre>Unnumbered text</pre>',
      ),
    });
  });
}

test("saves the full selection and lists it after returning from the bookshelf", async ({
  page,
}) => {
  await addSelectionFixture(page);
  const id = await openBook(page);
  await selectExcerpt(page, "#sample");
  const save = page.waitForResponse(
    (response) =>
      response.url().endsWith("/excerpts") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Save excerpt" }).click();
  const saved = await save;
  expect(saved.status()).toBe(201);
  expect(saved.request().postDataJSON()).toMatchObject({
    expectedAccount: "reader",
    text: sample,
    range: { start: { block: 2, offset: 0 }, end: { block: 2, offset: 27 } },
  });

  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page.getByRole("link", { name: /A Hand-Made Reading Book/ }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await page.getByRole("button", { name: "Excerpts", exact: true }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Excerpts" })
      .getByText(sample, { exact: true }),
  ).toBeVisible();
});
