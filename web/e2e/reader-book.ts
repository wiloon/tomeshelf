import path from "node:path";
import {
  test as base,
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { startServer, type TestServer } from "./server";

export const test = base.extend<{ server: TestServer }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured first argument.
  server: async ({}, use) => {
    const server = await startServer();
    await use(server);
    await server.stop();
  },
  baseURL: async ({ server }, use) => use(server.url),
  storageState: { cookies: [], origins: [] },
});

export const books = path.resolve(import.meta.dirname, "../../testdata/books");
const title = "A Hand-Made Reading Book";

export const defaults: {
  fontSize: number;
  lineHeight: number;
  width: number;
  theme: "light" | "dark" | "sepia";
  layout: "pages" | "scroll";
  wheelTurnsPages: boolean;
  repeatedLines: number;
  font: "default" | "literata" | "charter" | "source-serif-4";
} = {
  fontSize: 18,
  lineHeight: 1.6,
  width: 38,
  theme: "light",
  layout: "pages",
  font: "default",
  wheelTurnsPages: true,
  repeatedLines: 1,
};

export async function saveSettings(
  page: Page,
  settings: Partial<typeof defaults> = {},
) {
  const res = await page.request.put("/api/settings", {
    data: { ...defaults, ...settings },
  });
  expect(res.status()).toBe(204);
}

export function bookshelfBook(page: Page, title: string | RegExp) {
  return page
    .getByRole("list", { name: "All books" })
    .getByRole("link", { name: title });
}

export async function resumeBook(
  page: Page,
  book: Locator,
  options?: { force: boolean },
) {
  await book.click(options);
  await page.getByRole("link", { name: "Resume", exact: true }).click();
}

export async function openBookDetails(page: Page, id: string) {
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await bookshelfBook(page, new RegExp(title)).click();
  await expect(page).toHaveURL(`/books/${id}`);
}

export async function openHistoryFromBookshelf(page: Page, id: string) {
  await openBookDetails(page, id);
  await page
    .getByRole("link", { name: "Location history", exact: true })
    .click();
  await expect(page).toHaveURL(`/books/${id}/history`);
}

export async function openBook(
  page: Page,
  book = { file: "reader.epub", title },
): Promise<string> {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  await saveSettings(page);
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, book.file));
  await expect(page.getByRole("status")).toHaveText(`Imported ${book.title}.`);
  await resumeBook(page, bookshelfBook(page, new RegExp(book.title)));
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText("Document One");
  return new URL(page.url()).pathname.split("/")[2];
}

export function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

// Position saves the reader sends. Departure is flushed at once; arrival waits
// out the debounce, so callers can tell them apart by order.
export function positionPuts(page: Page): Request[] {
  const puts: Request[] = [];
  page.on("request", (req) => {
    if (
      req.method() === "PUT" &&
      /\/api\/books\/[^/]+\/position$/.test(req.url())
    ) {
      puts.push(req);
    }
  });
  return puts;
}

export function positionHref(req: Request): string {
  const href = (req.postDataJSON() as { href?: string }).href;
  return typeof href === "string" ? href : "";
}

// The third document of reader.epub. A failed document stays failed in the
// reader's cache, so a later success has to be a different document.
const failedDocument = "OEBPS/text/three.xhtml";

export async function failDocument(page: Page) {
  await page.route(`**/package/${failedDocument}`, (route) =>
    route.fulfill({ status: 500, body: "boom" }),
  );
}

export async function restoreDocument(page: Page) {
  await page.unroute(`**/package/${failedDocument}`);
}

// Hold the identity response until the reader has laid out its document.
export async function holdIdentity(page: Page, username: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/me", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({
      response,
      json: { ...(await response.json()), username },
    });
  });
  return release;
}

// Use the same fixture content with a different manifest title.
export async function overrideBookTitle(page: Page, title: string) {
  await page.route("**/manifest", async (route) => {
    const response = await route.fetch();
    const manifest = await response.json();
    manifest.metadata.title = title;
    await route.fulfill({ response, json: manifest });
  });
}

// The title and every toolbar control fit without covering one another.
export async function expectToolbarFit(
  page: Page,
  title: string,
  width: number,
) {
  const heading = page.getByRole("heading", { name: title });
  const toolbar = page.locator(".reading-toolbar");
  const titleBox = (await heading.boundingBox())!;
  const toolbarBox = (await toolbar.boundingBox())!;
  if (width >= 600) {
    const header = page.locator(".reader-shell > header");
    await expect(
      header.getByRole("heading", { name: "Tomeshelf" }),
    ).toBeVisible();
    const headerBox = (await header.boundingBox())!;
    expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(toolbarBox.y);
    expect(toolbarBox.height).toBeLessThanOrEqual(48);
    expect(
      Math.abs(
        titleBox.x + titleBox.width / 2 - toolbarBox.x - toolbarBox.width / 2,
      ),
    ).toBeLessThan(2);
    expect(titleBox.y).toBeGreaterThanOrEqual(toolbarBox.y);
    expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(
      toolbarBox.y + toolbarBox.height,
    );
  }
  const boxes = [
    titleBox,
    ...(await toolbar.locator("a, button").evaluateAll((elements) =>
      elements.map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      }),
    )),
  ];
  for (const [index, box] of boxes.entries()) {
    if (width >= 600) {
      expect(
        Math.abs(box.y + box.height / 2 - titleBox.y - titleBox.height / 2),
      ).toBeLessThan(2);
    }
    expect(box.x).toBeGreaterThanOrEqual(toolbarBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(
      toolbarBox.x + toolbarBox.width,
    );
    for (const other of boxes.slice(index + 1)) {
      expect(
        box.x + box.width <= other.x ||
          other.x + other.width <= box.x ||
          box.y + box.height <= other.y ||
          other.y + other.height <= box.y,
      ).toBe(true);
    }
  }
}
