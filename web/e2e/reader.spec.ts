import path from "node:path";
import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { controlContrast, expectQuietControl } from "./control-contrast";
import {
  bookshelfBook,
  expectToolbarFit,
  failDocument,
  holdIdentity,
  overrideBookTitle,
  positionHref,
  positionPuts,
  restoreDocument,
  resumeBook,
  saveSettings,
} from "./reader-book";
import { startServer, type TestServer } from "./server";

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
const title = "A Hand-Made Reading Book";

// These specs cover document navigation and the scroll layout. Paginated
// reading is pinned in pages.spec.ts; keep scroll here so Previous/Next stay
// document links and the window still scrolls.
async function saveScrollLayout(page: Page) {
  const res = await page.request.put("/api/settings", {
    data: {
      fontSize: 18,
      lineHeight: 1.6,
      width: 38,
      theme: "light",
      layout: "scroll",
      font: "default",
      wheelTurnsPages: true,
      repeatedLines: 1,
    },
  });
  expect(res.status()).toBe(204);
}

// Creates the admin, imports a fixture, chooses it in the library and
// returns its book id once its first document shows.
async function openBook(
  page: Page,
  book = { file: "reader.epub", title, text: "Document One" },
): Promise<string> {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  await saveScrollLayout(page);
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, book.file));
  await expect(page.getByRole("status")).toHaveText(`Imported ${book.title}.`);
  await resumeBook(page, bookshelfBook(page, new RegExp(book.title)));
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText(book.text);
  const id = new URL(page.url()).pathname.split("/")[2];
  return id;
}

function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

const contentsBook = {
  file: "toc.epub",
  title: "A Hand-Made Book With Contents",
  text: "CHAPTER I.",
};

// Opens the table of contents panel and returns it.
async function openContents(page: Page) {
  await page.getByRole("button", { name: "Contents" }).click();
  const panel = page.getByRole("navigation", { name: "Table of contents" });
  await expect(panel).toBeVisible();
  return panel;
}

function control(page: Page, name: "Previous" | "Next") {
  return page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name });
}

async function expectNotFound(page: Page) {
  await expect(page.getByRole("alert")).toHaveText(/not found/i);
  await expect(
    page.getByRole("link", { name: "Back to My Bookshelf" }),
  ).toHaveAttribute("href", "/");
  await expect(article(page)).toHaveCount(0);
}

test("a book opens at its first document and previous/next walk its reading order", async ({
  page,
  browser,
  server,
}) => {
  const id = await openBook(page);
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  await expect(control(page, "Next")).toHaveCSS("text-decoration-line", "none");

  await control(page, "Next").click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("Document Two");
  await expect(article(page)).not.toContainText("Document One");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(control(page, "Previous")).toBeVisible();

  await control(page, "Next").click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/3$`));
  await expect(article(page)).toContainText("Document Three");
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();

  await page.goBack();
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  await page.goBack();
  await expect(article(page)).toContainText("Document One");
  await page.goForward();
  await expect(article(page)).toContainText("Document Two");

  await page.reload();
  await expect(article(page)).toContainText("Document Two");
  await page.goto(`/books/${id}/read/3`);
  await expect(article(page)).toContainText("Document Three");

  // The text is in the page's own DOM.
  expect(
    await page.evaluate(() => ({
      iframes: document.querySelectorAll("iframe").length,
      shadowRoots: [...document.querySelectorAll("*")].filter(
        (el) => el.shadowRoot,
      ).length,
    })),
  ).toEqual({ iframes: 0, shadowRoots: 0 });

  // Signed out, a reading URL goes through sign-in.
  const signedOut = await browser.newContext({ baseURL: server.url });
  const anonymous = await signedOut.newPage();
  await anonymous.goto(`/books/${id}/read/2`);
  await expect(anonymous).toHaveURL(/\/signin$/);
  await signedOut.close();
});

test("a book with a translated title opens in the reader", async ({ page }) => {
  expect(
    (
      await page.request.post("/api/setup", {
        data: { username: "reader", password: "reader password" },
      })
    ).status(),
  ).toBe(201);
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "translated-title.epub"));
  await expect(page.getByRole("status")).toContainText("Imported");
  await resumeBook(page, bookshelfBook(page, /A Hand-Made Reading Book/));
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  const manifest = await page.request.get(
    new URL(page.url()).pathname
      .replace(/read\/1$/, "manifest")
      .replace("/books/", "/api/books/"),
  );
  expect(typeof (await manifest.json()).metadata.title).toBe("object");
  await expect(
    page.getByRole("heading", {
      name: /A Hand-Made Reading Book|Un livre artisanal/,
    }),
  ).toBeVisible();
  await expect(article(page)).toContainText("Document One");
});

test("unknown books and documents show not found", async ({ page }) => {
  const id = await openBook(page);
  for (const url of [
    "/books/999/read/1",
    `/books/${id}/read/0`,
    `/books/${id}/read/4`,
    `/books/${id}/read/abc`,
    `/books/${id}/read/1.5`,
    `/books/${id}/read/-1`,
  ]) {
    await page.goto(url);
    await expectNotFound(page);
  }

  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "empty-reading-order.epub"));
  await expect(page.getByRole("status")).toHaveText(
    "Imported A Book With No Reading Order.",
  );
  await resumeBook(page, bookshelfBook(page, /A Book With No Reading Order/));
  await expectNotFound(page);
});

test("a failed direct open shows an error, and a late response is discarded", async ({
  page,
}) => {
  const id = await openBook(page);
  await page.route("**/package/OEBPS/text/two.xhtml", (route) =>
    route.fulfill({ status: 500, body: "boom" }),
  );
  await page.goto(`/books/${id}/read/2`);
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(page.getByRole("alert")).toContainText("could not be loaded");
  await expect(
    page.getByRole("link", { name: "Back to My Bookshelf" }),
  ).toHaveAttribute("href", "/");
  await expect(article(page)).toHaveCount(0);
  await expect(page.getByText("Document One")).toHaveCount(0);
  await page.unroute("**/package/OEBPS/text/two.xhtml");

  // Document one answers only after the reader has moved on to document two.
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/package/OEBPS/text/one.xhtml", async (route) => {
    await released;
    await route.continue();
  });
  await page.goto(`/books/${id}/read/1`);
  await expect(
    page.getByRole("status").filter({ hasText: /loading/i }),
  ).toBeVisible();
  await control(page, "Next").click();
  await expect(article(page)).toContainText("Document Two");
  const late = page.waitForResponse("**/package/OEBPS/text/one.xhtml");
  release();
  await late;
  await page.waitForTimeout(200);
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  await expect(article(page)).not.toContainText("Document One");
});

test("the book's CSS is dropped, Trusted Types guard the article, and no CSP rule is broken", async ({
  page,
}) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/content security policy|trusted type/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  await openBook(page);
  const styling = await page.evaluate(() => {
    const content = document.getElementById("tomeshelf-content");
    const p = content?.querySelector("p");
    return {
      bookStyles: content?.querySelectorAll("link, style, [style]").length,
      bookSheets: [...document.styleSheets].filter((s) =>
        s.href?.includes("book.css"),
      ).length,
      pFont: p ? getComputedStyle(p).fontFamily : "",
      pColor: p ? getComputedStyle(p).color : "",
      pSize: p ? getComputedStyle(p).fontSize : "",
      articleFont: content ? getComputedStyle(content).fontFamily : "",
    };
  });
  expect(styling.bookStyles).toBe(0);
  expect(styling.bookSheets).toBe(0);
  expect(styling.pFont).toBe(styling.articleFont);
  expect(styling.articleFont).toMatch(/serif/);
  expect(styling.pFont).not.toMatch(/Comic Sans|monospace/);
  expect(styling.pColor).not.toBe("rgb(255, 0, 0)");
  expect(styling.pSize).not.toBe("40px");
  expect(violations).toEqual([]);

  const assignment = await page.evaluate(() => {
    const content = document.getElementById("tomeshelf-content");
    if (!content) {
      return "no article";
    }
    const before = content.innerHTML;
    try {
      content.innerHTML = "<p>Injected</p>";
      return "assigned";
    } catch (err) {
      return content.innerHTML === before
        ? (err as Error).name
        : "changed and threw";
    }
  });
  expect(assignment).toBe("TypeError");
  await expect(article(page)).not.toContainText("Injected");
});

test("links and images resolve against the document's path in the package", async ({
  page,
}) => {
  const id = await openBook(page);
  const wide = article(page).locator("img#wide");
  await expect(wide).toHaveAttribute(
    "src",
    `/api/books/${id}/package/OEBPS/images/wide.png`,
  );
  await expect(article(page).locator("img#fragment")).toHaveAttribute(
    "src",
    `/api/books/${id}/package/OEBPS/images/wide.png#detail`,
  );
  await expect(wide).not.toHaveAttribute("srcset", /./);
  await expect
    .poll(() => wide.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1600);
  await expect(article(page).locator("img#outside")).not.toHaveAttribute(
    "src",
    /./,
  );

  const link = (name: string) => article(page).locator(`a#${name}`);
  await expect(link("to-two")).toHaveAttribute(
    "href",
    `/books/${id}/read/2#second-target`,
  );
  await expect(link("to-local")).toHaveAttribute("href", "#local-target");
  for (const name of ["to-nav", "other-scheme"]) {
    await expect(link(name)).not.toHaveAttribute("href", /./);
    await expect(link(name)).toBeVisible();
  }
  for (const [name, href] of [
    ["external", "https://example.com/"],
    ["mail", "mailto:reader@example.com"],
  ]) {
    await expect(link(name)).toHaveAttribute("href", href);
    await expect(link(name)).toHaveAttribute("target", "_blank");
    await expect(link(name)).toHaveAttribute("rel", "noopener noreferrer");
  }

  await page.getByRole("button", { name: "Settings" }).click();
  const panel = page.getByRole("dialog", { name: "Reading settings" });
  await expect(panel).toBeVisible();
  await link("to-local").click();
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1#local-target$`));
  await expect(page.locator("#local-target")).toBeInViewport();

  // A marker on window survives only if the moves stay inside the app.
  await page.evaluate(() => Object.assign(window, { __samePage: true }));
  await link("to-two").click();
  await expect(page).toHaveURL(
    new RegExp(`/books/${id}/read/2#second-target$`),
  );
  await expect(article(page)).toContainText("Document Two");
  await expect(page.locator("#second-target")).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await link("back-to-one").click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("Document One");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => "__samePage" in window)).toBe(true);
});

test("reading fits phone and desktop widths", async ({ page }) => {
  const id = await openBook(page);
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/books/${id}/read/1`);
    const wide = article(page).locator("img#wide");
    await expect
      .poll(() => wide.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1600);
    const box = await page.evaluate(() => {
      const root = document.documentElement;
      const content = document.getElementById("tomeshelf-content");
      const img = document.getElementById("wide");
      return {
        overflow: root.scrollWidth - root.clientWidth,
        article: content?.getBoundingClientRect().width ?? 0,
        image: img?.getBoundingClientRect().width ?? Infinity,
      };
    });
    expect(box.overflow, `overflow at ${width} px`).toBe(0);
    expect(box.image).toBeLessThanOrEqual(box.article);
    if (width === 1280) {
      expect(box.article).toBeLessThanOrEqual(720);
    } else {
      expect(box.article).toBeGreaterThan(300);
    }
  }
});

function box(page: Page, selector: string) {
  return page
    .locator(selector)
    .evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
}

test("the text column keeps its width and left edge on every document", async ({
  page,
}) => {
  const id = await openBook(page);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    const columns: { n: number; left: number; width: number }[] = [];
    for (const n of [1, 2, 3]) {
      await page.goto(`/books/${id}/read/${n}`);
      await expect(article(page)).toContainText(
        `Document ${["One", "Two", "Three"][n - 1]}`,
      );
      const { left, width: w } = await box(page, "article#tomeshelf-content");
      columns.push({ n, left, width: w });
    }
    for (const column of columns) {
      expect(column, `document ${column.n} at ${width} px`).toEqual({
        ...columns[0],
        n: column.n,
      });
    }
  }
});

test("previous/next align with the text column", async ({ page }) => {
  const id = await openBook(page);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/books/${id}/read/2`);
    await expect(article(page)).toContainText("Document Two");
    const text = await box(page, "article#tomeshelf-content");
    const previous = await control(page, "Previous").evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    const next = await control(page, "Next").evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    expect(Math.abs(previous.left - text.left), `at ${width} px`).toBeLessThan(
      1,
    );
    expect(Math.abs(next.right - text.right), `at ${width} px`).toBeLessThan(1);
    expect(previous.left).toBeGreaterThan(0);
    expect(next.right).toBeLessThan(width);
  }
});

test("a Gutenberg-style document holding several chapters renders as one scroll", async ({
  page,
}) => {
  const id = await openBook(page, {
    file: "chapters.epub",
    title: "A Hand-Made Book of Chapters",
    text: "CHAPTER I.",
  });
  await expect(article(page).locator("h2")).toHaveText([
    "CHAPTER I.",
    "CHAPTER II.",
    "CHAPTER III.",
    "CHAPTER IV.",
  ]);
  const last = article(page).getByText("Chapter IV ends.");
  await expect(last).not.toBeInViewport();
  const scroll = await page.evaluate(() => {
    const root = document.documentElement;
    const content = document.getElementById("tomeshelf-content");
    return {
      pageScrolls: root.scrollHeight > root.clientHeight,
      articleClips: content
        ? content.scrollHeight > content.clientHeight + 1
        : true,
    };
  });
  expect(scroll).toEqual({ pageScrolls: true, articleClips: false });

  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await expect(last).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await control(page, "Next").click();
  await expect(article(page)).toContainText("A short note.");
});

test("a shared malicious book runs nothing and leaves nothing dangerous in the article", async ({
  page,
  context,
}) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const popups: string[] = [];
  context.on("page", (popup) => popups.push(popup.url()));

  const id = await openBook(page, {
    file: "malicious.epub",
    title: "A Hand-Made Malicious Book",
    text: "Malicious Document One",
  });
  expect(
    (
      await page.request.post("/api/admin/accounts", {
        data: { username: "member", password: "member password" },
      })
    ).status(),
  ).toBe(201);
  await page.request.delete("/api/session");
  expect(
    (
      await page.request.post("/api/session", {
        data: { username: "member", password: "member password" },
      })
    ).status(),
  ).toBe(204);
  await saveScrollLayout(page);
  expect(await (await page.request.get("/api/books")).json()).toEqual([]);
  await page.goto(`/books/${id}/read/1`);
  await expect(page.locator('meta[name="tomeshelf:book"]')).toHaveAttribute(
    "content",
    id,
  );
  const documents = [
    { n: 1, text: "Malicious Document One" },
    { n: 2, text: "Malicious Document Two" },
  ];
  for (const { n, text } of documents) {
    if (n > 1) {
      await control(page, "Next").click();
    }
    await expect(page).toHaveURL(new RegExp(`/books/${id}/read/${n}$`));
    await expect(article(page)).toContainText(text);

    // Activate whatever the payloads hang on.
    for (const target of await article(page).locator("a, p, details").all()) {
      await target.hover();
    }
    for (const name of [
      "js-link",
      "js-entity",
      "js-upper",
      "data-link",
      "js-tab",
    ]) {
      const link = article(page).locator(`a#${name}`);
      if ((await link.count()) > 0) {
        await link.click();
      }
    }
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(new RegExp(`/books/${id}/read/${n}$`));

    const found = await page.evaluate(() => {
      const content = document.getElementById("tomeshelf-content");
      const elements = content ? [...content.querySelectorAll("*")] : [];
      return {
        pwned: (window as { __pwned?: string }).__pwned ?? null,
        dangerous: elements
          .filter((el) =>
            el.matches(
              "script, iframe, frame, object, embed, form, input, button, textarea, select, meta, base, link, style, animate, set",
            ),
          )
          .map((el) => el.localName),
        handlers: elements.flatMap((el) =>
          el.getAttributeNames().filter((name) => name.startsWith("on")),
        ),
        scriptURLs: elements.flatMap((el) =>
          el
            .getAttributeNames()
            .map((name) => el.getAttribute(name) ?? "")
            .filter((value) =>
              /^(javascript|data|vbscript):/i.test(
                // biome-ignore lint/suspicious/noControlCharactersInRegex: URL parsers drop these characters.
                value.replace(/[\u0000-\u0020]/g, ""),
              ),
            ),
        ),
        forged: {
          containers: document.querySelectorAll("#tomeshelf-content").length,
          blocks: elements
            .filter((el) => el.hasAttribute("data-tomeshelf-block"))
            .map((el) => el.getAttribute("data-tomeshelf-block")),
        },
      };
    });
    expect(found.pwned).toBeNull();
    expect(found.dangerous).toEqual([]);
    expect(found.handlers).toEqual([]);
    expect(found.scriptURLs).toEqual([]);
    expect(found.forged.containers).toBe(1);
    expect(found.forged.blocks).toEqual(
      found.forged.blocks.map((_, i) => String(i + 1)),
    );
  }

  // Reloaded documents parse the book afresh; nothing runs then either.
  for (const { n, text } of documents) {
    await page.goto(`/books/${id}/read/${n}`);
    await expect(article(page)).toContainText(text);
  }
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => "__pwned" in window)).toBe(false);
  expect(dialogs).toEqual([]);
  expect(popups).toEqual([]);
  expect(await (await page.request.get("/api/books")).json()).toEqual([]);
});

test("the table of contents lists the book's entries, nested, at phone and desktop widths", async ({
  page,
}) => {
  const id = await openBook(page, contentsBook);
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/books/${id}/read/1`);
    await expect(article(page)).toContainText("CHAPTER I.");
    const panel = await openContents(page);
    const top = panel.getByRole("list").first();
    await expect(top.locator(":scope > li")).toHaveCount(3);
    const book = top.locator(":scope > li").first();
    await expect(book.getByRole("link", { name: "The Book" })).toBeVisible();
    await expect(book.getByRole("list").getByRole("link")).toHaveText([
      "Chapter I",
      "Chapter II",
      "Chapter III",
      "Chapter IV",
    ]);
    await expect(
      panel.getByRole("link", { name: "Chapter IV" }),
    ).toBeInViewport();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `overflow at ${width} px`).toBe(0);
    const right = await panel.evaluate(
      (el) => el.getBoundingClientRect().right,
    );
    expect(right, `panel at ${width} px`).toBeLessThanOrEqual(width);
  }
});

test("a table of contents entry opens its document at the entry's fragment", async ({
  page,
}) => {
  const id = await openBook(page, contentsBook);
  await control(page, "Next").click();
  await expect(article(page)).toContainText("The notes begin.");

  const panel = await openContents(page);
  await panel.getByRole("link", { name: "Chapter III" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1#chapter-3$`));
  await expect(panel).toBeHidden();
  const heading = article(page).locator("h2#chapter-3");
  await expect(heading).toBeInViewport();
  await expect(article(page).locator("h1")).not.toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("choosing the current table of contents entry returns to its fragment", async ({
  page,
}) => {
  await openBook(page, contentsBook);
  let panel = await openContents(page);
  await panel.getByRole("link", { name: "Chapter III" }).click();
  const heading = article(page).locator("h2#chapter-3");
  await expect(heading).toBeInViewport();

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(heading).not.toBeInViewport();
  panel = await openContents(page);
  await panel.getByRole("link", { name: "Chapter III" }).click();
  await expect(panel).toBeHidden();
  await expect(heading).toBeInViewport();
});

test("a book with no table of contents says so", async ({ page }) => {
  await openBook(page, {
    file: "no-toc.epub",
    title: "A Hand-Made Book Without Contents",
    text: "A book with no table of contents.",
  });
  const panel = await openContents(page);
  await expect(panel).toHaveText("This book has no table of contents.");
  await expect(panel.getByRole("link")).toHaveCount(0);
});

test("an entry outside the reading order is plain text, and its child and sibling still open", async ({
  page,
}) => {
  const id = await openBook(page, contentsBook);
  let panel = await openContents(page);
  const plates = panel.getByText("Plates", { exact: true });
  await expect(plates).toBeVisible();
  await expect(panel.getByRole("link", { name: "Plates" })).toHaveCount(0);
  expect(await plates.evaluate((el) => el.closest("a"))).toBeNull();

  await panel.getByRole("link", { name: "Notes" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("The notes begin.");

  panel = await openContents(page);
  await panel.getByRole("link", { name: "Afterword" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/3$`));
  await expect(article(page)).toContainText("The afterword closes the book.");
});

test("a note reference opens the endnote, and Back returns to the reference", async ({
  page,
}) => {
  const id = await openBook(page, contentsBook);
  const reference = article(page).locator("a#ref-1");
  await expect(reference).toHaveAttribute("href", `/books/${id}/read/2#note-1`);
  await reference.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(0);

  await reference.click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2#note-1$`));
  await expect(article(page)).toContainText("The first note, on the lantern.");
  await expect(article(page).locator("#note-1")).toBeInViewport();
  await expect(article(page).locator("h1")).not.toBeInViewport();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("CHAPTER I.");
  await expect(reference).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
});

async function expectIconTooltip(page: Page, button: Locator, width: number) {
  const tooltip = page.getByRole("tooltip");
  const name = (await button.getAttribute("aria-label"))!;
  const toolbar = page.locator(".reading-toolbar");
  const before = await toolbar.boundingBox();
  const bookBefore = await article(page).boundingBox();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await button.hover();
  await expect(tooltip).toBeHidden();
  await page.waitForTimeout(250);
  await expect(tooltip).toBeHidden();
  await expect(tooltip).toHaveText(name, { timeout: 1000 });
  const trigger = (await button.boundingBox())!;
  const box = (await tooltip.boundingBox())!;
  expect(box.y - trigger.y - trigger.height).toBeCloseTo(8, 0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  if (trigger.x + trigger.width / 2 + box.width / 2 <= width - 4) {
    expect(box.x + box.width / 2).toBeCloseTo(trigger.x + trigger.width / 2, 0);
  }
  await expect(tooltip).toHaveCSS("font-size", "12px");
  await expect(tooltip).toHaveCSS("padding", "4px 8px");
  await expect(tooltip).toHaveCSS("border-radius", "6px");
  expect(await controlContrast(tooltip)).toBeGreaterThanOrEqual(4.5);
  expect(await toolbar.boundingBox()).toEqual(before);
  expect(await article(page).boundingBox()).toEqual(bookBefore);
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();
  await button.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  expect(await tooltip.isVisible()).toBe(true);
  await expect(tooltip).toHaveText(name);
  await expect(button).toHaveCSS("outline-width", "2px");
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();
  await expect(button).toBeFocused();
}

test("reader toolbar controls remain readable and operable across layouts and themes", async ({
  page,
}) => {
  // One pass per layout, theme and width. That matrix exceeds the 30s
  // default on CI while checking the Previous control.
  test.setTimeout(150_000);
  const id = await openBook(page);
  const shortTitle = "Company of One";
  const username = "reader".repeat(40);
  const release = await holdIdentity(page, username);
  release();
  await overrideBookTitle(page, shortTitle);
  for (const layout of ["pages", "scroll"] as const) {
    for (const theme of ["light", "dark", "sepia"] as const) {
      await saveSettings(page, { layout, theme });
      await page.goto(`/books/${id}/read/1`);
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-layout",
        layout,
      );
      await expect(page.locator("html")).toHaveAttribute(
        "data-reading-theme",
        theme,
      );
      await expect(article(page)).toContainText("Document One");
      for (const width of [390, 768, 800, 900, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => window.scrollTo(0, 0));
        const surface = await page
          .locator(".reading-shell")
          .evaluate((shell) => {
            const style = getComputedStyle(shell);
            const rect = shell.getBoundingClientRect();
            const corners = [
              [0, 0],
              [innerWidth - 1, 0],
              [0, innerHeight - 1],
              [innerWidth - 1, innerHeight - 1],
            ];
            return {
              coversViewport:
                rect.left === 0 &&
                rect.top === 0 &&
                rect.right === innerWidth &&
                rect.bottom >= innerHeight,
              cornersCovered: corners.every(([x, y]) =>
                document.elementsFromPoint(x, y).includes(shell),
              ),
              background: style.backgroundColor,
              border: style.borderWidth,
              radius: style.borderRadius,
              shadow: style.boxShadow,
            };
          });
        expect(surface).toEqual({
          coversViewport: true,
          cornersCovered: true,
          background: {
            light: "oklch(0.985 0.001 106.423)",
            dark: "oklch(0.216 0.006 56.043)",
            sepia: "rgb(244, 236, 216)",
          }[theme],
          border: "0px",
          radius: "0px",
          shadow: "none",
        });
        await expectToolbarFit(page, shortTitle, width);
        const heading = page.getByRole("heading", { name: shortTitle });
        await expect(heading).toHaveCSS("text-align", "center");
        expect(
          await heading.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
        const controls = [
          page.getByRole("link", { name: "My Bookshelf", exact: true }),
          page
            .locator(".reading-toolbar")
            .getByRole("button", { name: "Bookmarks", exact: true }),
          page.getByRole("button", { name: "Contents", exact: true }),
          page.getByRole("button", { name: "Settings", exact: true }),
        ];
        await expect(controls[0]).toHaveText(
          width < 1024 ? "Bookshelf" : "My Bookshelf",
          { useInnerText: true },
        );
        for (const item of controls) {
          await expectQuietControl(item);
          await expect(item).toHaveCSS("text-decoration-line", "none");
          await expect(item.locator("svg[aria-hidden=true]")).toBeVisible();
          const fit = await item.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.height >= 44 &&
              r.width >= 44 &&
              r.left >= 0 &&
              r.right <= innerWidth &&
              el.scrollWidth <= el.clientWidth &&
              !el.closest("article") &&
              document.documentElement.scrollWidth <= innerWidth
            );
          });
          expect(fit).toBe(true);
        }
        const [, bookmarks, contents] = controls;
        expect(await bookmarks.getAttribute("title")).toBeNull();
        await bookmarks.focus();
        await page.keyboard.press("Tab");
        await expect(contents).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(
          page.getByRole("dialog", { name: "Contents" }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(
          page.getByRole("dialog", { name: "Contents" }),
        ).toBeHidden();
        await expect(contents).toBeFocused();
        const enter = page.getByRole("button", {
          name: "Immersive mode",
          exact: true,
        });
        await expectQuietControl(enter);
        await expect(enter.locator("svg")).toBeVisible();
        for (const button of [...controls.slice(1), enter]) {
          const compact = width < 1024;
          await expect(button).toHaveAttribute("aria-label", /.+/);
          if (button !== enter) {
            if (compact) await expect(button.locator("span")).toBeHidden();
            else await expect(button.locator("span")).toBeVisible();
          }
          if (compact || button === enter) {
            await expectIconTooltip(page, button, width);
          }
        }
        expect((await enter.boundingBox())!.width).toBeGreaterThanOrEqual(44);
        const account = page.getByRole("button", {
          name: username,
          exact: true,
        });
        const header = page.getByRole("banner");
        await expect(header.locator(":scope > *")).toHaveCount(2);
        await expect(header.getByRole("button")).toHaveCount(1);
        await expectQuietControl(account);
        expect((await account.boundingBox())!.width).toBeGreaterThanOrEqual(44);
        await expect(account).toHaveCSS("text-overflow", "ellipsis");
        expect(
          await account.evaluate((el) => el.scrollWidth > el.clientWidth),
        ).toBe(true);
        await account.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("menu", { name: "Account" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(account).toBeFocused();
        await enter.click();
        const exit = page.getByRole("button", { name: "Exit immersive mode" });
        await expect(exit).toBeInViewport();
        await expect(heading).toBeHidden();
        for (const control of controls) await expect(control).toBeHidden();
        await expect(page.getByRole("tooltip")).toBeHidden();
        await expectQuietControl(exit);

        const restoreBox = (await exit.boundingBox())!;
        expect(restoreBox.width).toBeGreaterThanOrEqual(44);
        const navBox = (await page
          .getByRole("navigation", { name: "Reading order" })
          .boundingBox())!;
        expect(restoreBox.x).toBeGreaterThanOrEqual(0);
        expect(restoreBox.x + restoreBox.width).toBeCloseTo(width - 16, 0);
        expect(restoreBox.y + restoreBox.height).toBeLessThanOrEqual(navBox.y);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(width);
        await expectIconTooltip(page, exit, width);
        await expect(exit).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("tooltip")).toBeHidden();
        await expect(enter).toBeVisible();
        if (layout === "scroll") {
          const previous = page.getByRole("button", { name: "Previous" });
          await expect(previous).toBeDisabled();
          await expectQuietControl(previous);
          const next = control(page, "Next");
          await expectQuietControl(next);
          await next.click();
          await expect(article(page)).toContainText("Document Two");
          const back = control(page, "Previous");
          await expectQuietControl(back);
          await back.click();
          await expect(article(page)).toContainText("Document One");
        }
      }
    }
  }
  await page.setViewportSize({ width: 768, height: 800 });
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("the reader omits Bookmarks when the account lacks the capability", async ({
  page,
}) => {
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), privateBookmarks: false },
    });
  });
  const id = await openBook(page);
  for (const layout of ["pages", "scroll"] as const) {
    await saveSettings(page, { layout });
    await page.goto(`/books/${id}/read/1`);
    const header = page.getByRole("banner");
    await expect(header.getByRole("button", { name: "reader" })).toBeVisible();
    await expect(header.locator(":scope > *")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Bookmarks" })).toHaveCount(
      0,
    );
    const actions = page.locator(".reading-toolbar-actions");
    const contents = actions.getByRole("button", { name: "Contents" });
    const immersive = actions.getByRole("button", { name: "Immersive mode" });
    await expect(actions.getByRole("button")).toHaveCount(3);
    const first = await contents.boundingBox();
    const last = await immersive.boundingBox();
    const group = await actions.boundingBox();
    if (!first || !last || !group) throw new Error("Expected toolbar actions");
    expect(first.x).toBe(group.x);
    expect(last.x + last.width).toBe(group.x + group.width);
  }
});

test("switching immersive mode dismisses the visible tooltip in both directions", async ({
  page,
}) => {
  await openBook(page);
  const tooltip = page.getByRole("tooltip");
  const enter = page.getByRole("button", {
    name: "Immersive mode",
    exact: true,
  });
  const exit = page.getByRole("button", {
    name: "Exit immersive mode",
    exact: true,
  });
  await enter.hover();
  await expect(tooltip).toHaveText("Immersive mode");
  await enter.click();
  await expect(exit).toBeVisible();
  await expect(tooltip).toBeHidden();
  await page.mouse.move(0, 0);
  await exit.hover();
  await expect(tooltip).toHaveText("Exit immersive mode");
  await exit.click();
  await expect(enter).toBeVisible();
  await expect(tooltip).toBeHidden();
});

test("tooltips follow the effective System theme and disappear when panels open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await openBook(page);
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  const contents = page.getByRole("button", { name: "Contents", exact: true });
  const tooltip = page.getByRole("tooltip");
  await settings.hover();
  await expect(tooltip).toHaveText("Settings");
  await settings.click();
  const panel = page.getByRole("dialog", { name: "Reading settings" });
  await expect(panel).toBeVisible();
  await expect(tooltip).toBeHidden();
  await panel.getByRole("radio", { name: "System" }).check();
  await panel.getByRole("button", { name: "Close" }).click();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute(
      "data-reading-theme",
      colorScheme,
    );
    await expectIconTooltip(page, contents, 800);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(tooltip).toHaveText("Contents");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Contents" })).toBeVisible();
    await expect(tooltip).toBeHidden();
    await page.keyboard.press("Escape");
  }
});

for (const width of [375, 1280]) {
  test(`immersive scroll keeps restore reachable at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const id = await openBook(page, {
      file: "chapters.epub",
      title: "A Hand-Made Book of Chapters",
      text: "CHAPTER I.",
    });
    const enter = page.getByRole("button", { name: "Immersive mode" });
    const exit = page.getByRole("button", { name: "Exit immersive mode" });
    const top = (await article(page).boundingBox())!.y;
    const settings = page.getByRole("button", { name: "Settings" });
    const panel = page.getByRole("dialog", { name: "Reading settings" });
    await settings.click();
    await expect(panel).toBeVisible();
    await enter.click();
    await expect(panel).toBeHidden();
    await expect(settings).toBeHidden();
    expect((await article(page).boundingBox())!.y).toBeLessThan(top);
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect(exit).toBeInViewport();
    await expect(article(page).getByText("Chapter IV ends.")).toBeInViewport();
    await control(page, "Next").click();
    await expect(article(page)).toContainText("A short note.");
    await expect(exit).toBeVisible();
    await page.reload();
    await expect(enter).toBeVisible();
    await page.goto(`/books/${id}/read/1`);
    await enter.click();
    const anchor = article(page).getByRole("heading", { name: "CHAPTER III." });
    await anchor.evaluate((el) => el.scrollIntoView());
    const restoreBox = (await exit.boundingBox())!;
    const contentBox = (await article(page).boundingBox())!;
    const hitBookText = await page.evaluate(
      ({ x, y }) =>
        Boolean(document.elementFromPoint(x, y)?.closest("#tomeshelf-content")),
      {
        x: (contentBox.x + restoreBox.x) / 2,
        y: restoreBox.y + restoreBox.height / 2,
      },
    );
    expect(hitBookText).toBe(true);
    const before = (await anchor.boundingBox())!.y;
    await page.waitForTimeout(1000);
    const saves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().endsWith("/position")) {
        saves.push(request.url());
      }
    });
    await exit.click();
    expect((await anchor.boundingBox())!.y).toBeCloseTo(before, 0);
    await expect(article(page)).toBeFocused();
    await page.waitForTimeout(1000);
    expect(saves).toEqual([]);
    await expect(page.getByRole("banner")).toBeVisible();
    await settings.click();
    await expect(panel).toBeVisible();
  });
}

test("leaving immersive reading resets it when the bookshelf reopens a book", async ({
  page,
}) => {
  await openBook(page);
  const enter = page.getByRole("button", {
    name: "Immersive mode",
    exact: true,
  });
  await enter.click();
  await page.goBack();
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(page.getByLabel("Import an EPUB")).toBeVisible();
  await expect(page.getByRole("banner")).toBeVisible();
  await resumeBook(page, bookshelfBook(page, new RegExp(title)));
  await expect(enter).toBeVisible();
});

test("cross-document scroll navigation keeps placement and position saves through a failed load", async ({
  page,
}) => {
  const id = await openBook(page);
  const puts = positionPuts(page);
  await page.evaluate(() => window.scrollTo(0, 600));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await control(page, "Next").click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("Document Two");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect
    .poll(() => puts.some((req) => /one\.xhtml/.test(positionHref(req))), {
      timeout: 300,
    })
    .toBe(true);
  await expect
    .poll(() => puts.some((req) => /two\.xhtml/.test(positionHref(req))), {
      timeout: 2000,
    })
    .toBe(true);
  const hrefs = () => puts.map(positionHref);
  expect(hrefs().findIndex((href) => /two\.xhtml/.test(href))).toBeGreaterThan(
    hrefs().findIndex((href) => /one\.xhtml/.test(href)),
  );

  await page.evaluate(() => window.scrollTo(0, 600));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await failDocument(page);
  const beforeFail = puts.length;
  const failed = page.waitForResponse("**/package/OEBPS/text/three.xhtml");
  await control(page, "Next").evaluate((el) => (el as HTMLElement).click());
  expect((await failed).status()).toBe(500);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("Document Two");
  await expect
    .poll(() => page.evaluate(() => Math.abs(window.scrollY - 600)))
    .toBeLessThan(50);
  await expect
    .poll(() => puts.length, { timeout: 300 })
    .toBeGreaterThan(beforeFail);
  expect(
    puts.slice(beforeFail).some((req) => /two\.xhtml/.test(positionHref(req))),
  ).toBe(true);
  await page.waitForTimeout(800);
  expect(hrefs().some((href) => /three\.xhtml/.test(href))).toBe(false);

  await restoreDocument(page);
  const beforeReturn = puts.length;
  await control(page, "Previous").click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/1$`));
  await expect(article(page)).toContainText("Document One");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  const back = page.getByRole("button", { name: "Return to reading position" });
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect
    .poll(() => page.evaluate(() => Math.abs(window.scrollY - 600)))
    .toBeLessThan(50);
  await expect(back).toHaveCount(0);
  expect(puts).toHaveLength(beforeReturn);
});
