import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { startServer, type TestServer } from "./server";

// The DOM contract for reading extensions (ADR-0006). A test that breaks
// here is a breaking change for extensions.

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

async function setUp(page: Page) {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  // Contract tests walk documents with the scroll layout's document links.
  await saveScrollLayout(page);
  await page.goto("/");
}

async function importBook(page: Page, file: string, title: string) {
  await page.getByLabel("Import an EPUB").setInputFiles(path.join(books, file));
  await expect(page.getByRole("status")).toHaveText(`Imported ${title}.`);
}

// Chooses the book in the library and returns its id once its first
// document shows.
async function chooseBook(page: Page, title: string, text: string) {
  await page.getByRole("link", { name: new RegExp(title) }).click();
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText(text);
  return new URL(page.url()).pathname.split("/")[2];
}

function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

function meta(page: Page, name: string) {
  return page.locator(`head meta[name="${name}"]`);
}

// Where the text lives: one article in the main DOM, with no iframe or
// shadow root anywhere on the page.
function containers(page: Page) {
  return page.evaluate(() => ({
    articles: document.querySelectorAll("#tomeshelf-content").length,
    inMainDocument:
      document.getElementById("tomeshelf-content")?.localName ?? null,
    iframes: document.querySelectorAll("iframe").length,
    shadowRoots: [...document.querySelectorAll("*")].filter(
      (el) => el.shadowRoot,
    ).length,
  }));
}

const inMainDom = {
  articles: 1,
  inMainDocument: "article",
  iframes: 0,
  shadowRoots: 0,
};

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

function nextDocument(page: Page) {
  return page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" })
    .click();
}

function blocks(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "#tomeshelf-content :is(p, h1, h2, h3, h4, h5, h6, li), [data-tomeshelf-block]",
      ),
    ].map((el) => ({
      tag: el.localName,
      n: el.getAttribute("data-tomeshelf-block"),
      text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 21),
    })),
  );
}

const chapters = "A Hand-Made Book of Chapters";

// The blocks of the Gutenberg-style document, numbered by hand from the
// fixture: pre-order, so each li comes before the p nested in it.
const chapterBlocks = [
  ["h1", "A Book of Chapters"],
  ["h2", "CHAPTER I."],
  ["p", "Chapter I begins. The"],
  ["p", "Chapter I ends. The t"],
  ["h2", "CHAPTER II."],
  ["p", "Chapter II begins. Th"],
  ["li", "First item Nested one"],
  ["li", "Nested one"],
  ["li", "Nested two paragraph"],
  ["p", "Nested two paragraph"],
  ["li", "Second item paragraph"],
  ["p", "Second item paragraph"],
  ["p", "A quoted paragraph"],
  ["h3", "A small heading"],
  ["p", "Chapter II ends. The "],
  ["h2", "CHAPTER III."],
  ["p", "Chapter III begins. T"],
  ["p", "Chapter III ends. The"],
  ["h2", "CHAPTER IV."],
  ["p", "Chapter IV begins. Th"],
  ["p", "Chapter IV ends. The "],
].map(([tag, text], i) => ({ tag, n: String(i + 1), text }));

test("reading pages carry the generator and book meta tags, updated on every move", async ({
  page,
}) => {
  await setUp(page);
  await importBook(page, "chapters.epub", chapters);
  await importBook(page, "reader.epub", "A Hand-Made Reading Book");
  await expect(meta(page, "tomeshelf:book")).toHaveCount(0);

  const id = await chooseBook(page, chapters, "CHAPTER I.");
  // The id is the SHA-256 of the original (ADR-0015).
  expect(id).toMatch(/^[0-9a-f]{64}$/);
  await expect(meta(page, "generator")).toHaveCount(1);
  await expect(meta(page, "generator")).toHaveAttribute(
    "content",
    /^tomeshelf \S+$/,
  );
  await expect(meta(page, "tomeshelf:book")).toHaveCount(1);
  await expect(meta(page, "tomeshelf:book")).toHaveAttribute("content", id);
  await expect(meta(page, "tomeshelf:restores-position")).toHaveCount(1);
  await expect(meta(page, "tomeshelf:restores-position")).toHaveAttribute(
    "content",
    "true",
  );

  await nextDocument(page);
  await expect(article(page)).toContainText("A short note.");
  await expect(meta(page, "generator")).toHaveCount(1);
  await expect(meta(page, "generator")).toHaveAttribute(
    "content",
    /^tomeshelf \S+$/,
  );
  await expect(meta(page, "tomeshelf:book")).toHaveCount(1);
  await expect(meta(page, "tomeshelf:book")).toHaveAttribute("content", id);
  await expect(meta(page, "tomeshelf:restores-position")).toHaveCount(1);

  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(meta(page, "tomeshelf:book")).toHaveCount(0);
  await expect(meta(page, "generator")).toHaveCount(0);
  await expect(meta(page, "tomeshelf:restores-position")).toHaveCount(0);
  const other = await chooseBook(
    page,
    "A Hand-Made Reading Book",
    "Document One",
  );
  expect(other).not.toBe(id);
  await expect(meta(page, "tomeshelf:book")).toHaveCount(1);
  await expect(meta(page, "tomeshelf:book")).toHaveAttribute("content", other);
  await expect(meta(page, "generator")).toHaveCount(1);
  await expect(meta(page, "tomeshelf:restores-position")).toHaveCount(1);
});

test("extension Locate advertises the live render without changing the reading contract", async ({
  page,
}) => {
  await setUp(page);
  await importBook(page, "chapters.epub", chapters);
  const bookId = await chooseBook(page, chapters, "CHAPTER I.");
  const content = article(page);
  await expect(content).toHaveAttribute("data-tomeshelf-locate", "1");
  const readRender = async () =>
    Number(await content.getAttribute("data-tomeshelf-render"));
  const begin = (render: number, requestId: string) =>
    content.evaluate(
      (el, detail) => {
        let ack: object | null = null;
        const record = (event: Event) => {
          ack = (event as CustomEvent).detail;
        };
        el.addEventListener("tomeshelf:locate-ack", record);
        el.dispatchEvent(new CustomEvent("tomeshelf:locate-begin", { detail }));
        el.removeEventListener("tomeshelf:locate-ack", record);
        return ack;
      },
      { requestId, render },
    );
  const first = await readRender();
  const previous: { ack?: object } = {};
  await expect
    .poll(
      async () => (previous.ack = (await begin(first, "first")) ?? undefined),
    )
    .toMatchObject({ bookId, document: 1 });
  await nextDocument(page);
  await expect(content).toContainText("A short note.");
  const render = await readRender();
  expect(render).not.toBe(first);
  expect(await begin(first, "stale")).toBeNull();
  await expect
    .poll(() => begin(render, "current"))
    .toMatchObject({
      requestId: "current",
      bookId,
      document: 2,
      render,
      token: expect.any(Number),
    });
  await content.evaluate(
    (el, ack) =>
      el.dispatchEvent(
        new CustomEvent("tomeshelf:locate-complete", {
          detail: { ...ack, block: 1, offset: 0 },
        }),
      ),
    previous.ack,
  );
  expect(await begin(render, "busy")).toBeNull();
  expect(await containers(page)).toEqual(inMainDom);
});

test("one article holds the text in the main DOM, with blocks numbered per document", async ({
  page,
}) => {
  await setUp(page);
  await importBook(page, "chapters.epub", chapters);
  const id = await chooseBook(page, chapters, "CHAPTER I.");

  expect(await containers(page)).toEqual(inMainDom);
  expect(await blocks(page)).toEqual(chapterBlocks);

  await page.reload();
  await expect(article(page)).toContainText("CHAPTER I.");
  expect(await blocks(page)).toEqual(chapterBlocks);

  const noteBlocks = [
    { tag: "h1", n: "1", text: "Notes" },
    { tag: "p", n: "2", text: "A short note." },
  ];
  await nextDocument(page);
  await expect(page).toHaveURL(new RegExp(`/books/${id}/read/2$`));
  await expect(article(page)).toContainText("A short note.");
  expect(await containers(page)).toEqual(inMainDom);
  expect(await blocks(page)).toEqual(noteBlocks);

  await page.goto(`/books/${id}/read/2`);
  await expect(article(page)).toContainText("A short note.");
  expect(await containers(page)).toEqual(inMainDom);
  expect(await blocks(page)).toEqual(noteBlocks);
});

test("the book's own contract markup never survives", async ({ page }) => {
  await setUp(page);
  await importBook(page, "malicious.epub", "A Hand-Made Malicious Book");
  const id = await chooseBook(
    page,
    "A Hand-Made Malicious Book",
    "Malicious Document One",
  );
  for (const n of [1, 2]) {
    await page.goto(`/books/${id}/read/${n}`);
    await expect(article(page)).toContainText(
      n === 1 ? "Malicious Document One" : "Malicious Document Two",
    );
    const forged = await page.evaluate(() => ({
      containers: document.querySelectorAll("#tomeshelf-content").length,
      metasInArticle: document.querySelectorAll("#tomeshelf-content meta")
        .length,
      books: [...document.querySelectorAll('meta[name="tomeshelf:book"]')].map(
        (el) => el.getAttribute("content"),
      ),
      generators: [...document.querySelectorAll('meta[name="generator"]')].map(
        (el) => el.getAttribute("content"),
      ),
      otherContractAttributes: [
        ...document.querySelectorAll("#tomeshelf-content *"),
      ].flatMap((el) =>
        [...el.attributes]
          .map((attr) => attr.name)
          .filter(
            (name) =>
              name.startsWith("data-tomeshelf-") &&
              name !== "data-tomeshelf-block",
          ),
      ),
    }));
    expect(forged.containers).toBe(1);
    expect(forged.metasInArticle).toBe(0);
    expect(forged.books).toEqual([id]);
    expect(forged.generators).toHaveLength(1);
    expect(forged.generators[0]).toMatch(/^tomeshelf \S+$/);
    expect(forged.otherContractAttributes).toEqual([]);

    const numbered = await blocks(page);
    expect(numbered.length).toBeGreaterThan(0);
    expect(numbered.map((block) => block.n)).toEqual(
      numbered.map((_, i) => String(i + 1)),
    );
    expect(numbered.every((block) => /^(p|h[1-6]|li)$/.test(block.tag))).toBe(
      true,
    );
  }
});

// The reading mark (ADR-0010) is drawn outside the article: clicking the
// text moves it without touching the article's text or block numbers.
test("the reading mark stays outside the article, hidden from assistive technology and from pointers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  const settings = await page.request.put("/api/settings", {
    data: {
      fontSize: 18,
      lineHeight: 1.6,
      width: 38,
      theme: "light",
      layout: "pages",
      font: "default",
      wheelTurnsPages: true,
      repeatedLines: 1,
    },
  });
  expect(settings.status()).toBe(204);
  await page.goto("/");
  await importBook(
    page,
    "clicked-line.epub",
    "A Hand-Made Book of Clicked Lines",
  );
  await chooseBook(page, "A Hand-Made Book of Clicked Lines", "Clicked Lines");

  const snapshot = () =>
    article(page).evaluate((el) => ({
      text: el.textContent,
      blocks: [...el.querySelectorAll("[data-tomeshelf-block]")].map((b) =>
        b.getAttribute("data-tomeshelf-block"),
      ),
    }));
  const before = await snapshot();
  const word = await article(page).evaluate((el) => {
    const n = el.querySelector("#opening")?.firstChild as Text;
    const range = document.createRange();
    const i = n.data.indexOf("K002");
    range.setStart(n, i);
    range.setEnd(n, i + 1);
    const r = range.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(word.x, word.y);

  const readingMark = page.locator("[data-tomeshelf-reading-mark]");
  await expect(readingMark).toBeVisible();
  await expect(readingMark).toHaveCount(1);
  await expect(
    article(page).locator("[data-tomeshelf-reading-mark]"),
  ).toHaveCount(0);
  await expect(readingMark).toHaveAttribute("aria-hidden", "true");
  await expect(readingMark).toHaveCSS("pointer-events", "none");
  expect(await snapshot()).toEqual(before);
});
