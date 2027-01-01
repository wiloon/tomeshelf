import path from "node:path";
import { expect, type Page, type Route } from "@playwright/test";
import {
  article,
  books,
  bookshelfBook,
  failDocument,
  openBook,
  resumeBook,
  saveSettings,
  test,
} from "./reader-book";

const sample = "A 😀 book with inline text.";

test("opens full excerpts from the reader and My Bookshelf at both widths", async ({
  page,
}) => {
  const id = await openBook(page);
  const text = `A long passage with ${"unbroken".repeat(20)} words.\n`.repeat(
    60,
  );
  await seedExcerpt(
    page,
    `/api/books/${id}/excerpts`,
    "one",
    text,
    text.length,
  );
  const resume = () =>
    page.request.get(`/api/books/${id}/position`).then((res) => res.json());
  const before = await resume();
  const address = `/books/${id}/excerpts`;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 390) {
      await page.getByRole("link", { name: "My Bookshelf" }).click();
      await page
        .getByRole("button", {
          name: /More actions for A Hand-Made Reading Book/,
        })
        .click();
      await page
        .getByRole("menuitem", { name: "Excerpts", exact: true })
        .click({ timeout: 3500 });
    } else await excerptsLink(page).click({ timeout: 3500 });
    await expect(page).toHaveURL(address);
    if (width === 390) await page.reload();
    await expect(
      page.getByRole("heading", { name: "A Hand-Made Reading Book" }),
    ).toBeVisible();
    const passage = page
      .getByRole("listitem")
      .filter({ hasText: "A long passage" })
      .locator("p");
    await expect.poll(() => passage.textContent()).toBe(text);
    expect(
      await passage.evaluate((p) => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        return {
          horizontallyFits:
            document.documentElement.scrollWidth === innerWidth &&
            p.scrollWidth === p.clientWidth,
          scrolls: window.scrollY > 0,
          clipped: p.scrollHeight > p.clientHeight,
        };
      }),
    ).toEqual({ horizontallyFits: true, scrolls: true, clipped: false });
  }
  expect(await resume()).toEqual(before);
});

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
  await resumeBook(page, bookshelfBook(page, /A Hand-Made Reading Book/));
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await openExcerpt(page, sample);
  await expect.poll(() => visibleHighlight(page)).toBe(sample);
  await expect(article(page).locator("#sample em")).toHaveText("book");
});

const excerptsLink = (page: Page) =>
  page.getByRole("link", { name: "Excerpts", exact: true });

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
  expect(await response.json()).toMatchObject({ created: true });
}

const excerptRow = (page: Page, text: string) =>
  page
    .getByRole("listitem")
    .filter({ has: page.getByText(text, { exact: true }) });

async function openExcerpt(page: Page, text: string) {
  if (!new URL(page.url()).pathname.endsWith("/excerpts"))
    await excerptsLink(page).click();
  await excerptRow(page, text)
    .getByRole("button", { name: "Go to passage", exact: true })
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
      const highlighter = button.locator("svg line");
      await expect(highlighter).toHaveCount(1);
      const quoteMarks = excerptsLink(page).locator("svg path");
      await expect(quoteMarks).toHaveCount(2);
      for (const mark of await quoteMarks.all())
        await expect(mark).toBeVisible();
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
      await expect(feedback).toBeVisible();
      await page.clock.runFor(600);
      await expect(feedback).toBeHidden({ timeout: 500 });
      expect(await button.locator("svg").innerHTML()).toBe(icon);

      await button.click();
      await expect(feedback).toHaveText("Already saved.");
      expect(await button.locator("svg").innerHTML()).toBe(icon);
      await page.clock.runFor(2500);
      await button.click();
      await expect(feedback).toHaveText("Already saved.");
      await page.clock.runFor(2500);
      await expect(feedback).toBeVisible();
      await page.clock.runFor(600);
      await expect(feedback).toBeHidden({ timeout: 500 });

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

      await excerptsLink(page).click();
      expect(await feedback.count()).toBe(0);
      await expect(page.getByRole("listitem")).toHaveCount(1);
    });
  }
}

function readLayoutOffset(page: Page) {
  return article(page).evaluate((el) =>
    el.ownerDocument.documentElement.dataset.readingLayout === "pages"
      ? el.scrollLeft
      : window.scrollY,
  );
}

async function setupResumedReader(page: Page, layout: "pages" | "scroll") {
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
  const resumeOffset = await readLayoutOffset(page);
  return { id, endpoint, position, resume, resumeOffset, readResume };
}

async function expectReturnToResume(page: Page, resumeOffset: number) {
  await page
    .getByRole("button", { name: "Return to reading position" })
    .click();
  await expect(page).toHaveURL(/\/read\/1$/);
  await expect(
    page.getByText("Temporary navigation", { exact: true }),
  ).not.toBeVisible();
  await expect
    .poll(async () => Math.abs((await readLayoutOffset(page)) - resumeOffset))
    .toBeLessThan(12);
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

  test(`reopens exact sources from refreshed Excerpts and preserves resume in ${layout}`, async ({
    page,
  }) => {
    const { id, endpoint, position, resume, resumeOffset, readResume } =
      await setupResumedReader(page, layout);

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

    await excerptsLink(page).click();
    await page.reload();
    expect(await readResume()).toEqual(resume);

    // Deliver the source before either prerequisite, then release one at a time.
    const held = ["/api/settings", position].map((pathname) => {
      let capture!: (route: Route) => void;
      const request = new Promise<Route>((resolve) => {
        capture = resolve;
      });
      return {
        request,
        registered: page.route((url) => url.pathname === pathname, capture, {
          times: 1,
        }),
      };
    });
    await Promise.all(held.map(({ registered }) => registered));
    const loadedSource = page.waitForResponse(
      "**/package/OEBPS/text/two.xhtml",
    );
    await openExcerpt(page, "Document Tw");
    await expect(page).toHaveURL(/\/read\/2$/);
    const requests = await Promise.all(held.map(({ request }) => request));
    await (await loadedSource).finished();
    const first = layout === "pages" ? 0 : 1;
    const delivered = page.waitForResponse(
      (response) => response.request() === requests[first].request(),
    );
    await requests[first].continue();
    await (await delivered).finished();
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    await expect(article(page)).toHaveCount(0);
    await requests[1 - first].continue();

    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => visibleHighlight(page)).toBe("Document Tw");
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-layout",
      layout,
    );
    expect(await readResume()).toEqual(resume);
    await expectReturnToResume(page, resumeOffset);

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
      await expect(page).toHaveURL(`/books/${id}/excerpts`);
      await expect(excerptRow(page, text)).toBeVisible();
    }
    expect(await readResume()).toEqual(resume);
  });

  test(`dismisses the excerpt highlight on the first click in ${layout}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route("**/package/OEBPS/text/two.xhtml", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace(
          "</h1>",
          '</h1>\n<details id="note"><summary>Note</summary><p>Detail</p></details>',
        ),
      });
    });
    const { endpoint, resume, resumeOffset, readResume } =
      await setupResumedReader(page, layout);
    const excerptText = "Document Tw";

    await seedExcerpt(page, endpoint, "two", excerptText, excerptText.length);

    const hasHighlight = () =>
      page.evaluate(() => CSS.highlights.has("tomeshelf-excerpt"));
    const articleWidth = () =>
      article(page).evaluate((el) => el.getBoundingClientRect().width);
    const waitFrames = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );

    for (const target of ["text", "margin"] as const) {
      await openExcerpt(page, excerptText);
      await expect(
        page.getByText("Temporary navigation", { exact: true }),
      ).toBeVisible();
      await expect.poll(() => visibleHighlight(page)).toBe(excerptText);

      if (target === "text") {
        // Unrelated clicks outside the reading area and keyboard activations
        // inside it must not consume the dismissal before the first mouse click.
        const accountButton = page.getByRole("button", {
          name: "reader",
          exact: true,
        });
        await accountButton.click();
        await expect(accountButton).toHaveAttribute("aria-expanded", "true");
        expect(await hasHighlight()).toBe(true);
        await expect.poll(() => visibleHighlight(page)).toBe(excerptText);
        await page.keyboard.press("Escape");
        await expect(accountButton).toHaveAttribute("aria-expanded", "false");

        const note = article(page).locator("details#note");
        await note.locator("summary").focus();
        await page.keyboard.press("Enter");
        await expect(note).toHaveAttribute("open", "");
        expect(await hasHighlight()).toBe(true);
        await expect.poll(() => visibleHighlight(page)).toBe(excerptText);
      }

      const point = await article(page).evaluate((el, kind) => {
        const range = [...(CSS.highlights.get("tomeshelf-excerpt") ?? [])][0];
        if (!(range instanceof Range)) throw new Error("Expected highlight");
        const rangeBox = range.getBoundingClientRect();
        if (kind === "text") {
          return {
            x: rangeBox.left + rangeBox.width / 2,
            y: rangeBox.top + rangeBox.height / 2,
          };
        }
        const articleBox = el.getBoundingClientRect();
        if (articleBox.left < 16)
          throw new Error(`Expected left margin, got ${articleBox.left}`);
        const x = Math.max(4, articleBox.left / 2);
        const y = rangeBox.top + rangeBox.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit && (el.contains(hit) || hit.closest("a, button")))
          throw new Error("Expected blank surrounding margin");
        return { x, y };
      }, target);

      if (target === "text") {
        await article(page).evaluate((el) => {
          (window as { __extensionClicks?: number }).__extensionClicks = 0;
          el.addEventListener(
            "click",
            (event) => {
              const win = window as { __extensionClicks?: number };
              win.__extensionClicks = (win.__extensionClicks ?? 0) + 1;
              event.preventDefault();
              event.stopPropagation();
            },
            { once: true },
          );
        });
      }

      await page.mouse.click(point.x, point.y);

      if (target === "text") {
        expect(
          await page.evaluate(
            () => (window as { __extensionClicks?: number }).__extensionClicks,
          ),
        ).toBe(1);
      }

      await expect.poll(hasHighlight).toBe(false);
      expect(await visibleHighlight(page)).toBeNull();

      const widthBefore = await articleWidth();
      await page.setViewportSize({ width: 480, height: 800 });
      await expect.poll(articleWidth).toBeLessThan(widthBefore);
      await waitFrames();
      expect(await hasHighlight()).toBe(false);

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect.poll(articleWidth).toBeGreaterThan(480);
      await waitFrames();
      expect(await hasHighlight()).toBe(false);
    }

    await openExcerpt(page, excerptText);
    await expect.poll(() => visibleHighlight(page)).toBe(excerptText);
    expect(await readResume()).toEqual(resume);

    await expectReturnToResume(page, resumeOffset);
    expect(await readResume()).toEqual(resume);

    await excerptsLink(page).click();
    await expect(excerptRow(page, excerptText)).toBeVisible();
  });

  test(`records excerpt jump history and preserves resume in ${layout}`, async ({
    page,
  }) => {
    const { id, endpoint, resume, resumeOffset, readResume } =
      await setupResumedReader(page, layout);
    type HistoryRow = {
      writeOrder: number;
      source: string;
      locator: {
        href: string;
        locations: {
          progression: number;
          cssSelector?: string;
          characterOffset?: number;
        };
      };
    };
    const readHistory = async (): Promise<HistoryRow[]> => {
      const response = await page.request.get(`/api/books/${id}/history`);
      expect(response.ok()).toBe(true);
      const rows: HistoryRow[] = await response.json();
      return rows.sort((a, b) => a.writeOrder - b.writeOrder);
    };

    await seedExcerpt(page, endpoint, "one", "Document One", 12);
    await seedExcerpt(page, endpoint, "two", "Document Two", 12);
    await seedExcerpt(page, endpoint, "three", "Document Three", 14);
    await seedExcerpt(page, endpoint, "one", "Wrong saved text", 11);

    await expect
      .poll(async () => (await readHistory()).length)
      .toBeGreaterThan(0);
    const initialHistory = await readHistory();

    // Reader Excerpts link when departure already matches the last history
    // entry coalesces jump-departure and appends jump-arrival.
    await openExcerpt(page, "Document Two");
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => visibleHighlight(page)).toBe("Document Two");
    await expect
      .poll(async () => (await readHistory()).slice(initialHistory.length))
      .toMatchObject([
        {
          source: "jump-arrival",
          locator: {
            href: "OEBPS/text/two.xhtml",
            locations: {
              cssSelector: '[data-tomeshelf-block="1"]',
              characterOffset: 0,
            },
          },
        },
      ]);
    expect(await readResume()).toEqual(resume);

    // Temporary move inside the jumped document preserves resume.
    const afterFirstJump = await readHistory();
    if (layout === "pages") await page.keyboard.press("ArrowRight");
    else await page.mouse.wheel(0, 1800);
    await expect
      .poll(async () => (await readHistory()).length)
      .toBeGreaterThan(afterFirstJump.length);
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    expect(await readResume()).toEqual(resume);

    // Known no-op from a settled view that differs from the history tail writes
    // nothing: a direct open of document 1 settles at block 1 without writing
    // history while the persisted history tail stays in document 2.
    const beforeNoOp = await readHistory();
    expect(beforeNoOp.at(-1)?.locator.href).toBe("OEBPS/text/two.xhtml");
    await page.goto(`/books/${id}/read/1`);
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect(article(page)).toContainText("Document One");
    expect(await readHistory()).toEqual(beforeNoOp);
    await openExcerpt(page, "Document One");
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => visibleHighlight(page)).toBe("Document One");
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    expect(await readHistory()).toEqual(beforeNoOp);
    expect(await readResume()).toEqual(resume);

    // Return to reading position restores resume without writing history.
    await expectReturnToResume(page, resumeOffset);
    expect(await readResume()).toEqual(resume);
    const beforeDistinctJump = await readHistory();

    // Reader Excerpts link from a departure distinct from the last history
    // entry records jump-departure then jump-arrival in order.
    await openExcerpt(page, "Document One");
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => visibleHighlight(page)).toBe("Document One");
    await expect
      .poll(async () => (await readHistory()).slice(beforeDistinctJump.length))
      .toMatchObject([
        {
          source: "jump-departure",
          locator: {
            href: "OEBPS/text/one.xhtml",
            locations: {
              cssSelector: resume.locations.cssSelector,
              characterOffset: resume.locations.characterOffset,
            },
          },
        },
        {
          source: "jump-arrival",
          locator: {
            href: "OEBPS/text/one.xhtml",
            locations: {
              cssSelector: '[data-tomeshelf-block="1"]',
              characterOffset: 0,
            },
          },
        },
      ]);
    const afterDistinctJump = await readHistory();
    expect(
      afterDistinctJump[beforeDistinctJump.length].locator.locations
        .progression,
    ).toBeGreaterThan(0);
    expect(
      afterDistinctJump[beforeDistinctJump.length + 1].locator.locations
        .progression,
    ).toBeLessThan(resume.locations.progression);
    expect(await readResume()).toEqual(resume);

    // Failed placement writes nothing.
    await openExcerpt(page, "Wrong saved text");
    await expect(
      page.getByText("Could not reopen the excerpt.", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(`/books/${id}/excerpts`);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    expect(await readHistory()).toEqual(afterDistinctJump);

    // Cancellation while loading writes nothing.
    let captureDoc!: (route: Route) => void;
    const heldDoc = new Promise<Route>((resolve) => {
      captureDoc = resolve;
    });
    await page.route("**/package/OEBPS/text/three.xhtml", captureDoc, {
      times: 1,
    });
    await openExcerpt(page, "Document Three");
    const heldRoute = await heldDoc;
    const docResponse = await heldRoute.fetch();
    expect(docResponse.ok()).toBe(true);
    await expect(page).toHaveURL(new RegExp(`/books/${id}/read/3$`));
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    const docRequest = heldRoute.request();
    const docSettled = new Promise<void>((resolve) => {
      const done = (req: typeof docRequest) => {
        if (req !== docRequest) return;
        page.off("requestfinished", done);
        page.off("requestfailed", done);
        resolve();
      };
      page.on("requestfinished", done);
      page.on("requestfailed", done);
    });
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Excerpts", exact: true }),
    ).toBeVisible();
    await heldRoute.fulfill({ response: docResponse }).catch(() => {});
    await docSettled;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    expect(await readHistory()).toEqual(afterDistinctJump);

    // My Bookshelf entry has no known departure and records jump-arrival alone.
    await page.getByRole("link", { name: "My Bookshelf" }).click();
    await page
      .getByRole("button", {
        name: /More actions for A Hand-Made Reading Book/,
      })
      .click();
    await page
      .getByRole("menuitem", { name: "Excerpts", exact: true })
      .click({ timeout: 3500 });
    await expect(page).toHaveURL(`/books/${id}/excerpts`);
    await openExcerpt(page, "Document Two");
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).toBeVisible();
    await expect.poll(() => visibleHighlight(page)).toBe("Document Two");
    await expect
      .poll(async () => (await readHistory()).slice(afterDistinctJump.length))
      .toMatchObject([
        {
          source: "jump-arrival",
          locator: {
            href: "OEBPS/text/two.xhtml",
            locations: {
              cssSelector: '[data-tomeshelf-block="1"]',
              characterOffset: 0,
            },
          },
        },
      ]);
    expect(await readResume()).toEqual(resume);

    // Move within the temporary view before promotion; only Continue reading
    // here promotes that moved view to resume.
    const beforePromoteMove = await readHistory();
    if (layout === "pages") await page.keyboard.press("ArrowRight");
    else await page.mouse.wheel(0, 1800);
    await expect
      .poll(async () => (await readHistory()).length)
      .toBeGreaterThan(beforePromoteMove.length);
    const movedView = (await readHistory()).at(-1)?.locator;
    expect(movedView).toMatchObject({
      href: "OEBPS/text/two.xhtml",
    });
    expect(movedView?.locations.progression).toBeGreaterThan(0);
    expect(await readResume()).toEqual(resume);

    await page
      .getByRole("button", { name: "Continue reading here", exact: true })
      .click();
    await expect(
      page.getByText("Temporary navigation", { exact: true }),
    ).not.toBeVisible();
    await expect.poll(readResume).toEqual(movedView);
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
      await excerptsLink(page).click();
      await expect(
        page.getByRole("heading", { name: "Excerpts", exact: true }),
      ).toBeVisible();
      await page.goBack();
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
      await excerptsLink(page).click({ timeout: 1500 });
      await expect(
        page.getByRole("heading", { name: "Excerpts", exact: true }),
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
        await expect(
          page.getByText("Excerpt saved.", { exact: true }),
        ).toHaveCount(0);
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
      await resumeBook(page, bookshelfBook(page, /A Hand-Made Reading Book/));
    }

    await openExcerpt(page, text);
    await expect.poll(() => visibleHighlight(page)).toBe(text);
    const feedback = toolbarFeedback(page);
    await page.getByRole("button", { name: "Save excerpt" }).click();
    await expect(feedback).toContainText("Select text");

    await selectExcerpt(page, "h1");
    const release = await holdSave(page);

    await routeExcerptList(page, async (route) => {
      await expect(page.getByText("Loading excerpts…")).toBeVisible();
      await expect(excerptRow(page, text)).toHaveCount(0);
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
      const otherBook = bookshelfBook(page, /A Hand-Made EPUB 3/);
      const address = await otherBook.getAttribute("href");
      await resumeBook(page, otherBook);
      await expect(page).toHaveURL(`${address}/read/1`);
    }

    await release();
    expect(await saveFeedback(page).count()).toBe(0);
    await expect(feedback).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => CSS.highlights.has("tomeshelf-excerpt")))
      .toBe(false);
    await excerptsLink(page).click();
    await expect(page.getByText("No saved excerpts.")).toBeVisible();
  });
}

test("removes an excerpt with the initiating account", async ({ page }) => {
  const id = await openBook(page);
  const endpoint = `/api/books/${id}/excerpts`;
  await seedExcerpt(page, endpoint, "one", "Document One", 12);
  await excerptsLink(page).click();
  await expect(excerptRow(page, "Document One")).toBeVisible();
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

test("revalidates a warm list on account changes and after catalog removal", async ({
  page,
}) => {
  let username = "reader";
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), username },
    });
  });
  const id = await openBook(page);
  const text = "Document One";
  await seedExcerpt(page, `/api/books/${id}/excerpts`, "one", text, 12);
  const row = excerptRow(page, text);
  const failure = page.getByText("Could not load excerpts.");
  await excerptsLink(page).click();
  await expect(row).toBeVisible();

  async function changeAccount(next: string) {
    username = next;
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(
      page.getByRole("button", { name: next, exact: true }),
    ).toBeVisible();
  }

  await changeAccount("another-reader");
  await expect(failure).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Remove excerpt" }),
  ).toHaveCount(0);
  await changeAccount("reader");
  await expect(row).toBeVisible();

  await page.goBack();
  await expect(article(page)).toBeVisible();
  expect((await page.request.delete(`/api/library/books/${id}`)).status()).toBe(
    204,
  );
  await routeExcerptList(page, async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(404);
    await expect(page.getByText("Loading excerpts…")).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Go to passage" }),
    ).toHaveCount(0);
    await route.fulfill({ response });
  });
  await page.goForward();
  await expect(failure).toBeVisible();
  await expect(row).toHaveCount(0);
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
  await excerptsLink(page).click();
  await expect(page.getByText("No saved excerpts.")).toBeVisible();
  await page.goBack();
  fail = true;
  await excerptsLink(page).click();
  await expect(page.getByText("Could not load excerpts.")).toBeVisible();
  await page.goBack();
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
    if (
      new URL(request.url()).pathname.startsWith("/api/") &&
      request.url().includes("/excerpts")
    )
      requests.push(request.url());
  });
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), privateExcerpts: false },
    });
  });
  const id = await openBook(page);
  await expect(
    page.getByRole("button", { name: "reader", exact: true }),
  ).toBeVisible();
  await selectExcerpt(page, "h1");
  await expect(excerptsLink(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save excerpt" })).toHaveCount(
    0,
  );
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await page
    .getByRole("button", { name: /More actions for A Hand-Made Reading Book/ })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Excerpts", exact: true }),
  ).toHaveCount(0);
  await page.goto(`/books/${id}/excerpts`);
  await expect(page.getByText("Excerpts are unavailable.")).toBeVisible();
  expect(requests).toEqual([]);
});
