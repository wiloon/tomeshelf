import path from "node:path";
import { expect, type Page, type Route } from "@playwright/test";
import {
  article,
  books,
  failDocument,
  openBook,
  saveSettings,
  test,
} from "./reader-book";

const sample = "A 😀 book with inline text.";

async function selectExcerpt(page: Page, selector: string) {
  await article(page)
    .locator(selector)
    .evaluate((element) => {
      const selection = window.getSelection();
      const { firstChild, lastChild } = element;
      if (
        !selection ||
        !(firstChild instanceof Text) ||
        !(lastChild instanceof Text)
      )
        throw new Error("Expected selectable text");
      selection.setBaseAndExtent(lastChild, lastChild.length, firstChild, 0);
    });
}

async function addSelectionFixture(page: Page) {
  await page.route("**/package/OEBPS/text/one.xhtml", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text())
        .replace("Document One</h1>", "\n  Document One</h1>")
        .replace(
          "</h1>",
          '</h1>\n<p id="sample">A 😀 <em>book</em> with inline text.</p>\n<pre>Unnumbered text</pre>',
        ),
    });
  });
}

test("saves and reopens the full selection after returning from the bookshelf", async ({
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
  await openExcerpt(page, sample);
  await expect.poll(() => visibleHighlight(page)).toBe(sample);
  await expect(article(page).locator("#sample em")).toHaveText("book");
});

const excerptsButton = (page: Page) =>
  page.getByRole("button", { name: "Excerpts", exact: true });

const saveButton = (page: Page) =>
  page.getByRole("button", { name: "Save excerpt" });
const toolbarFeedback = (page: Page) =>
  page.locator('.reading-excerpts [aria-live="polite"]');
const saveFeedback = (page: Page) =>
  toolbarFeedback(page).filter({
    hasText: /^(Excerpt saved|Already saved)\.$/,
  });

function routeExcerptList(page: Page, handle: (route: Route) => Promise<void>) {
  return page.route(
    (url) => /^\/api\/books\/[^/]+\/excerpts$/.test(url.pathname),
    (route) =>
      route.request().method() === "GET" ? handle(route) : route.fallback(),
  );
}

async function holdSave(page: Page) {
  let capture!: (route: Route) => void;
  const captured = new Promise<Route>((resolve) => {
    capture = resolve;
  });
  await page.route("**/excerpts", capture, { times: 1 });
  await saveButton(page).click();
  const route = await captured;
  expect(route.request().method()).toBe("POST");
  const response = await route.fetch();
  expect(response.status()).toBe(201);
  return async () => {
    const delivered = page.waitForResponse(
      (result) => result.request() === route.request(),
    );
    await route.fulfill({ response });
    await (await delivered).finished();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  };
}

async function seedExcerpt(
  page: Page,
  endpoint: string,
  document: string,
  text: string,
  end: number,
) {
  const response = await page.request.post(endpoint, {
    data: {
      expectedAccount: "reader",
      idempotencyKey: text,
      href: `OEBPS/text/${document}.xhtml`,
      range: { start: { block: 1, offset: 0 }, end: { block: 1, offset: end } },
      text,
    },
  });
  expect(response.status()).toBe(201);
}

async function openExcerpt(page: Page, text: string) {
  await excerptsButton(page).click();
  await page
    .getByRole("button", { name: text, exact: true })
    .click({ timeout: 3000 });
}

function visibleHighlight(page: Page) {
  return article(page).evaluate((el) => {
    const range = [...(CSS.highlights.get("tomeshelf-excerpt") ?? [])][0];
    if (
      !(range instanceof Range) ||
      !el.contains(range.commonAncestorContainer)
    )
      return null;
    const box = range.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + 1,
      box.top + box.height / 2,
    );
    return hit && el.contains(hit) ? range.toString() : null;
  });
}

for (const layout of ["pages", "scroll"] as const) {
  for (const width of [390, 1280]) {
    test(`confirms first and repeat saves in ${layout} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await addSelectionFixture(page);
      const id = await openBook(page);
      await saveSettings(page, { layout });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-layout",
        layout,
      );

      const button = saveButton(page);
      const feedback = saveFeedback(page);
      const readResume = async () =>
        (await page.request.get(`/api/books/${id}/position`)).json();
      const passage = article(page).locator("#sample");
      const readPassage = () =>
        passage.evaluate((element) => ({
          markup: element.outerHTML,
          position: element.getBoundingClientRect().toJSON(),
          highlight: CSS.highlights.has("tomeshelf-excerpt"),
        }));
      const before = await readPassage();
      const resume = await readResume();
      const icon = await button.locator("svg").innerHTML();
      const box = await button.boundingBox();
      await page.clock.install();
      await selectExcerpt(page, "#sample");
      await button.click();
      await expect(feedback).toHaveText("Excerpt saved.");
      expect(await button.locator("svg").innerHTML()).not.toBe(icon);
      expect(await button.boundingBox()).toEqual(box);

      await page.clock.runFor(2500);
      await button.click();
      await expect(feedback).toHaveText("Already saved.");
      expect(await button.locator("svg").innerHTML()).toBe(icon);
      await page.clock.runFor(2500);
      await button.click();
      await expect(feedback).toHaveText("Already saved.");
      await page.clock.runFor(2500);
      await expect(feedback).toBeVisible();
      await page.clock.runFor(1700);
      await expect(feedback).toBeHidden();

      expect(await readPassage()).toEqual(before);
      expect(await readResume()).toEqual(resume);

      await button.click();
      await expect(feedback).toHaveText("Already saved.");
      await page
        .getByRole(layout === "pages" ? "button" : "link", {
          name: "Next",
          exact: true,
        })
        .click({ trial: true });
      await expect(feedback).toBeVisible();

      await excerptsButton(page).click();
      expect(await feedback.count()).toBe(0);
      await expect(
        page.getByRole("dialog", { name: "Excerpts" }).getByRole("listitem"),
      ).toHaveCount(1);
    });
  }
}

for (const layout of ["pages", "scroll"] as const) {
  test(`keeps a failed save retryable in ${layout}`, async ({ page }) => {
    await openBook(page);
    await saveSettings(page, { layout });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-layout",
      layout,
    );
    const button = saveButton(page);
    const failure = toolbarFeedback(page).filter({
      hasText: "Could not save the excerpt.",
    });
    const rejectSave = (route: Route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 500 })
        : route.fallback();
    await page.route("**/excerpts", rejectSave, { times: 1 });
    await page.clock.install();
    await selectExcerpt(page, "h1");
    await button.click();
    await expect(failure).toBeVisible();
    await expect(button).toBeEnabled();
    await page.clock.runFor(4500);
    await expect(failure).toBeVisible();
    await page.mouse.wheel(0, 100);
    await page.clock.runFor(200);
    await expect(failure).toBeVisible();
    await expect(failure).toHaveText(
      "Could not save the excerpt. Select the text and try again.",
    );

    await selectExcerpt(page, "h1");
    const release = await holdSave(page);
    await expect(failure).toBeHidden();
    await release();
    await expect(saveFeedback(page)).toHaveText("Excerpt saved.");
  });

  test(`saves and reopens formatted selections in ${layout}`, async ({
    page,
  }) => {
    await addSelectionFixture(page);
    const id = await openBook(page);
    if (layout === "scroll") {
      await saveSettings(page, { layout });
      await page.reload();
    }
    const saveButton = page.getByRole("button", { name: "Save excerpt" });
    const heading = article(page).locator("h1");
    await heading.evaluate((el) => {
      const { firstChild } = el;
      if (!(firstChild instanceof Text))
        throw new Error("Expected leading formatting whitespace");
      window.getSelection()?.setBaseAndExtent(firstChild, 0, firstChild, 3);
    });
    await saveButton.click();
    await expect(
      page.getByText("Select text in a numbered block to save an excerpt."),
    ).toBeVisible();

    await article(page)
      .locator("#sample")
      .evaluate((el) => {
        const { previousSibling, nextSibling } = el;
        if (!(previousSibling instanceof Text && nextSibling instanceof Text))
          throw new Error("Expected inter-block formatting whitespace");
        window
          .getSelection()
          ?.setBaseAndExtent(previousSibling, 0, nextSibling, 1);
      });
    await saveButton.click();
    await expect(
      page.getByText("Excerpt saved.", { exact: true }),
    ).toBeVisible();
    await selectExcerpt(page, "h1");
    await saveButton.click();
    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/books/${id}/excerpts`);
        return (await response.json()).map((row: { text: string }) => row.text);
      })
      .toEqual(["\n  Document One", sample]);
    await openExcerpt(page, "Document One");
    await expect.poll(() => visibleHighlight(page)).toBe("\n  Document One");
  });

  test(`reopens exact excerpts and rolls back failed jumps in ${layout}`, async ({
    page,
  }) => {
    const id = await openBook(page);
    const endpoint = `/api/books/${id}/excerpts`;
    if (layout === "scroll") {
      await saveSettings(page, { layout });
      await page.reload();
    }
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-layout",
      layout,
    );
    const position = `/api/books/${id}/position`;
    const readResume = async () => (await page.request.get(position)).json();
    if (layout === "pages") await page.keyboard.press("ArrowRight");
    else await page.mouse.wheel(0, 1800);
    await expect
      .poll(async () => (await readResume())?.locations?.progression)
      .toBeGreaterThan(0);
    const resume = await readResume();

    await seedExcerpt(page, endpoint, "one", "Document On", 11);
    await seedExcerpt(page, endpoint, "two", "Document Tw", 11);
    await seedExcerpt(page, endpoint, "one", "Wrong saved text", 12);
    await seedExcerpt(page, endpoint, "one", "Out of bounds", 9999);
    await seedExcerpt(page, endpoint, "three", "Document Three", 14);
    await failDocument(page);
    await routeExcerptList(page, async (route) => {
      const response = await route.fetch();
      const excerpts = await response.json();
      await route.fulfill({
        response,
        json: [
          ...excerpts,
          {
            ...excerpts[0],
            id: 9999,
            href: "missing.xhtml",
            text: "Missing document",
          },
        ],
      });
    });

    for (const [n, text] of [
      [1, "Document On"],
      [2, "Document Tw"],
    ] as const) {
      await openExcerpt(page, text);
      await expect(page).toHaveURL(new RegExp(`/read/${n}$`));
      await expect(
        page.getByText("Temporary navigation", { exact: true }),
      ).toBeVisible();
      await expect.poll(() => visibleHighlight(page)).toBe(text);
    }

    for (const text of [
      "Wrong saved text",
      "Out of bounds",
      "Document Three",
      "Missing document",
    ]) {
      await openExcerpt(page, text);
      await expect(
        page.getByText("Could not reopen the excerpt.", { exact: true }),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/read\/2$/);
      await expect.poll(() => visibleHighlight(page)).toBe("Document Tw");
      await expect(
        page.getByText("Temporary navigation", { exact: true }),
      ).toBeVisible();
    }
    expect(await readResume()).toEqual(resume);
    await page
      .getByRole("button", { name: "Return to reading position" })
      .click();
    await expect(page).toHaveURL(/\/read\/1$/);
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).not.toBeVisible();
    expect(await readResume()).toEqual(resume);
    if (layout === "scroll") {
      await page.getByRole("link", { name: "Next", exact: true }).click();
      await expect(page).toHaveURL(/\/read\/2$/);
    }
  });
}

for (const width of [390, 1280]) {
  test(`Scroll temporary controls remain clickable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const id = await openBook(page);
    await saveSettings(page, { layout: "scroll" });
    await page.reload();
    await seedExcerpt(
      page,
      `/api/books/${id}/excerpts`,
      "one",
      "Document One",
      12,
    );
    await openExcerpt(page, "Document One");
    const actions = page.locator(".reading-position-actions");
    await expect(actions).toBeVisible();
    for (const atEnd of [false, true]) {
      await page.evaluate((end) => {
        const bottom = document.documentElement.scrollHeight;
        window.scrollTo(0, end ? bottom : (bottom - innerHeight) / 2);
      }, atEnd);
      const excerpts = page.locator(".reading-excerpts");
      const excerptBox = await excerpts.boundingBox();
      const actionBox = await actions.boundingBox();
      const articleBox = await article(page).boundingBox();
      if (!excerptBox || !actionBox || !articleBox)
        throw new Error("Expected the document and both sets of controls");
      expect(excerptBox.y + excerptBox.height).toBeLessThanOrEqual(actionBox.y);
      if (atEnd)
        expect(articleBox.y + articleBox.height).toBeLessThanOrEqual(
          excerptBox.y,
        );
      await page
        .getByRole("button", { name: "Save excerpt" })
        .click({ trial: true });
      await page
        .getByRole("button", { name: "Return to reading position" })
        .click({ trial: true });
      await excerptsButton(page).click();
      await expect(
        page.getByRole("dialog", { name: "Excerpts" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });
}

for (const width of [320, 390, 1280]) {
  test(`Scroll selection feedback leaves reading-order controls clear at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await addSelectionFixture(page);
    await openBook(page);
    await saveSettings(page, { layout: "scroll" });
    await page.reload();
    await selectExcerpt(page, "pre");
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await page.getByRole("button", { name: "Save excerpt" }).click();

    const status = toolbarFeedback(page).filter({
      hasText: "Select text in a numbered block to save an excerpt.",
    });
    const order = page.getByRole("navigation", { name: "Reading order" });
    const feedback = await status.boundingBox();
    const previous = await order
      .getByText("Previous", { exact: true })
      .boundingBox();
    const next = await order.getByText("Next", { exact: true }).boundingBox();
    if (!feedback || !previous || !next)
      throw new Error(
        "Expected selection feedback and both reading-order controls",
      );
    expect(previous.x + previous.width).toBeLessThanOrEqual(feedback.x);
    expect(feedback.x + feedback.width).toBeLessThanOrEqual(next.x);
  });
}

for (const dismissal of [
  "page turn",
  "document navigation",
  "Escape",
  "Excerpts",
] as const) {
  test(`ignores a held save after ${dismissal}`, async ({ page }) => {
    await openBook(page);
    if (dismissal === "document navigation") {
      await saveSettings(page, { layout: "scroll" });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-layout",
        "scroll",
      );
    }
    await selectExcerpt(page, "h1");
    const release = await holdSave(page);

    if (dismissal === "Escape") {
      await page.keyboard.press("Escape");
    } else if (dismissal === "Excerpts") {
      await excerptsButton(page).click({ timeout: 1500 });
      await expect(
        page.getByRole("dialog", { name: "Excerpts" }),
      ).toBeVisible();
    } else {
      const next = page.getByRole(
        dismissal === "page turn" ? "button" : "link",
        { name: "Next", exact: true },
      );
      await next.click();
      if (dismissal === "document navigation")
        await expect(article(page)).toContainText("Document Two");
    }

    if (dismissal !== "Excerpts")
      await expect(saveButton(page)).toBeEnabled({ timeout: 1500 });

    if (dismissal === "Escape") {
      await selectExcerpt(page, "h1");
      await saveButton(page).click({ timeout: 1500 });
      await expect(saveFeedback(page)).toHaveText("Already saved.");
      await release();
      await expect(saveFeedback(page)).toHaveText("Already saved.");
    } else {
      await release();
      if (dismissal === "Excerpts") {
        const dialog = page.getByRole("dialog", { name: "Excerpts" });
        expect(
          await dialog.getByText("Excerpt saved.", { exact: true }).count(),
        ).toBe(0);
        await page.keyboard.press("Escape");
      }
      expect(await saveFeedback(page).count()).toBe(0);
    }
  });
}

for (const scope of ["account", "book"] as const) {
  test(`keeps cached excerpts, feedback and highlight scoped when switching ${scope}`, async ({
    page,
  }) => {
    let username = "reader";
    if (scope === "account") {
      await page.route("**/api/me", async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: { ...(await response.json()), username },
        });
      });
    }

    const id = await openBook(page);
    const endpoint = `/api/books/${id}/excerpts`;
    const text = "Document One";
    await seedExcerpt(page, endpoint, "one", text, 12);
    if (scope === "book") {
      await page.getByRole("link", { name: "My Bookshelf" }).click();
      await page
        .getByLabel("Import an EPUB")
        .setInputFiles(path.join(books, "epub3.epub"));
      await expect(page.getByRole("status")).toHaveText(
        "Imported A Hand-Made EPUB 3.",
      );
      await page
        .getByRole("link", { name: /A Hand-Made Reading Book/ })
        .click();
    }

    await openExcerpt(page, text);
    await expect.poll(() => visibleHighlight(page)).toBe(text);
    const feedback = toolbarFeedback(page);
    await page.getByRole("button", { name: "Save excerpt" }).click();
    await expect(feedback).toContainText("Select text");

    await selectExcerpt(page, "h1");
    const release = await holdSave(page);

    const dialog = page.getByRole("dialog", { name: "Excerpts" });
    await routeExcerptList(page, async (route) => {
      await expect(dialog.getByText("Loading excerpts…")).toBeVisible();
      await expect(dialog.getByRole("button", { name: text })).toHaveCount(0);
      if (scope === "account") await route.fulfill({ json: [] });
      else await route.continue();
    });
    if (scope === "account") {
      username = "another-reader";
      await page.evaluate(() =>
        window.dispatchEvent(new Event("visibilitychange")),
      );
      await expect(
        page.getByRole("button", { name: username, exact: true }),
      ).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
    } else {
      await page.getByRole("link", { name: "My Bookshelf" }).click();
      const otherBook = page.getByRole("link", { name: /A Hand-Made EPUB 3/ });
      const address = await otherBook.getAttribute("href");
      await otherBook.click();
      await expect(page).toHaveURL(`${address}/1`);
    }

    await release();
    expect(await saveFeedback(page).count()).toBe(0);
    await expect(feedback).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => CSS.highlights.has("tomeshelf-excerpt")))
      .toBe(false);
    await excerptsButton(page).click();
    await expect(dialog.getByText("No saved excerpts.")).toBeVisible();
  });
}

test("removes an excerpt with the initiating account", async ({ page }) => {
  const id = await openBook(page);
  const endpoint = `/api/books/${id}/excerpts`;
  await seedExcerpt(page, endpoint, "one", "Document One", 12);
  await excerptsButton(page).click();
  await expect(
    page.getByRole("button", { name: "Document One", exact: true }),
  ).toBeVisible();
  const removed = page.waitForRequest(
    (request) =>
      request.method() === "DELETE" && request.url().includes(endpoint),
  );
  await page
    .getByRole("button", { name: "Remove excerpt" })
    .click({ timeout: 3000 });
  expect((await removed).postDataJSON()).toEqual({ expectedAccount: "reader" });
  await expect(page.getByText("No saved excerpts.")).toBeVisible();
  expect(await (await page.request.get(endpoint)).json()).toEqual([]);
});

test("reports unavailable lists and unsupported selections while reading works", async ({
  page,
}) => {
  await addSelectionFixture(page);
  let fail = false;
  await routeExcerptList(page, async (route) => {
    if (!fail) {
      await expect(page.getByText("Loading excerpts…")).toBeVisible();
      await route.continue();
    } else await route.fulfill({ status: 500 });
  });
  await openBook(page);
  const dialog = page.getByRole("dialog", { name: "Excerpts" });
  await excerptsButton(page).click();
  await expect(dialog.getByText("No saved excerpts.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  fail = true;
  await excerptsButton(page).click();
  await expect(dialog.getByText("Could not load excerpts.")).toBeVisible();
  await page.keyboard.press("Escape");
  await selectExcerpt(page, "pre");
  const saveButton = page.getByRole("button", { name: "Save excerpt" });
  const feedback = page.getByText(
    "Select text in a numbered block to save an excerpt.",
  );
  await page.clock.install();
  await saveButton.click();
  await expect(feedback).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(feedback).toBeHidden({ timeout: 1000 });

  await saveButton.click();
  await expect(feedback).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(feedback).toBeHidden();

  await saveButton.click();
  await expect(feedback).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(feedback).toBeHidden({ timeout: 1000 });
  await expect(article(page)).toBeVisible();
  await expect
    .poll(() => article(page).evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
});

test("an identity without the capability has no excerpt controls or requests", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/excerpts")) requests.push(request.url());
  });
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), privateExcerpts: false },
    });
  });
  await openBook(page);
  await expect(
    page.getByRole("button", { name: "reader", exact: true }),
  ).toBeVisible();
  await selectExcerpt(page, "h1");
  await expect(excerptsButton(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save excerpt" })).toHaveCount(
    0,
  );
  expect(requests).toEqual([]);
});
