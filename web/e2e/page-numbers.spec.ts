import path from "node:path";
import {
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import { controlContrast } from "./control-contrast";
import { bookshelfBook, resumeBook } from "./reader-book";
import { startServer, type TestServer } from "./server";

// Estimated page numbers below the spread (ADR-0010 Page numbers, issue #128).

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
const hint =
  "Page numbers are estimates and change with window size and reading settings.";

async function openBook(page: Page, layout: "pages" | "scroll" = "pages") {
  const setup = await page.request.post("/api/setup", {
    data: { username: "reader", password: "reader password" },
  });
  expect(setup.status()).toBe(201);
  const res = await page.request.put("/api/settings", {
    data: {
      fontSize: 18,
      lineHeight: 1.6,
      width: 38,
      theme: "light",
      layout,
      font: "default",
      wheelTurnsPages: true,
      repeatedLines: 1,
    },
  });
  expect(res.status()).toBe(204);
  await page.goto("/");
  await page
    .getByLabel("Import an EPUB")
    .setInputFiles(path.join(books, "reader.epub"));
  await expect(page.getByRole("status")).toHaveText(`Imported ${title}.`);
  await resumeBook(page, bookshelfBook(page, new RegExp(title)));
  await expect(page).toHaveURL(/\/books\/[^/]+\/read\/1$/);
  await expect(article(page)).toContainText("Document One");
}

async function resize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await settleSpread(page);
}

async function settleSpread(page: Page) {
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
}

function article(page: Page) {
  return page.locator("article#tomeshelf-content");
}

function nav(page: Page) {
  return page.getByRole("navigation", { name: "Reading order" });
}

function pageNumbers(page: Page) {
  return nav(page).getByTitle(hint);
}

// The shown numbers: the spread's first and last page and the page count.
async function numbers(page: Page) {
  await expect(pageNumbers(page)).toHaveText(/^\d+(–\d+)? \/ \d+$/);
  const text = (await pageNumbers(page).textContent()) ?? "";
  const [, first, last, total] =
    text.match(/^(\d+)(?:–(\d+))? \/ (\d+)$/) ?? [];
  return {
    first: Number(first),
    last: Number(last ?? first),
    total: Number(total),
  };
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Missing bounding box for ${locator}`);
  return box;
}

for (const width of [768, 1280]) {
  test(`the pages footer follows the article with only the layout gap at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openBook(page);
    await expect(pageNumbers(page)).toBeVisible();
    const content = await boxOf(article(page));
    const footer = await boxOf(nav(page));
    const gap = await nav(page)
      .locator("..")
      .evaluate((layout) => Number.parseFloat(getComputedStyle(layout).rowGap));
    expect(footer.y - (content.y + content.height)).toBeCloseTo(gap, 1);
  });
}

for (const width of [768, 1280]) {
  for (const immersive of [false, true]) {
    test(`temporary controls preserve the pages footer at ${width}px in ${immersive ? "immersive" : "normal"} mode`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await openBook(page);
      if (immersive) {
        await page.getByRole("button", { name: "Immersive mode" }).click();
      }
      const footer = nav(page);
      const previous = footer.getByRole("button", { name: "Previous" });
      const next = footer.getByRole("button", { name: "Next" });
      const resume = footer.getByRole("button", {
        name: "Return to reading position",
      });
      const promote = footer.getByRole("button", {
        name: "Continue reading here",
      });
      const progress = footer.getByRole("progressbar");
      const status = footer.getByRole("status");
      const geometry = async () => [
        await boxOf(article(page)),
        await boxOf(footer),
      ];
      const spreadStart = () => article(page).evaluate((el) => el.scrollLeft);

      await expect(progress).toBeVisible();
      await expect(status).toBeEmpty();
      const liveStatus = await status.elementHandle();
      const before = await geometry();
      const initial = await pageNumbers(page).textContent();
      await next.click();
      await expect(pageNumbers(page)).not.toHaveText(initial ?? "");
      const reviewed = (await pageNumbers(page).textContent()) ?? "";
      await next.click();
      await expect(pageNumbers(page)).not.toHaveText(reviewed);
      await previous.click();
      await expect(pageNumbers(page)).toHaveText(reviewed);
      await expect(resume).toBeVisible();
      await expect(promote).toBeVisible();
      await expect(progress).toHaveCount(0);
      await expect
        .poll(() => liveStatus.textContent())
        .toBe("Temporary navigation");
      expect(await geometry()).toEqual(before);

      const footerBox = before[1];
      expect(footerBox.x).toBeGreaterThanOrEqual(0);
      expect(footerBox.x + footerBox.width).toBeLessThanOrEqual(width);
      const boxes = await Promise.all(
        [previous, pageNumbers(page), resume, promote, next].map(boxOf),
      );
      for (const [i, box] of boxes.entries()) {
        const left =
          i === 0 ? footerBox.x : boxes[i - 1].x + boxes[i - 1].width;
        expect(box.x).toBeGreaterThanOrEqual(left);
        expect(box.x + box.width).toBeLessThanOrEqual(
          footerBox.x + footerBox.width,
        );
        expect(box.y).toBeGreaterThanOrEqual(footerBox.y);
        expect(box.y + box.height).toBeLessThanOrEqual(
          footerBox.y + footerBox.height,
        );
      }

      const start = await spreadStart();
      expect(start).toBeGreaterThan(0);
      await resume.focus();
      await page.keyboard.press("Tab");
      await expect(promote).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(progress).toBeVisible();
      await expect.poll(() => liveStatus.textContent()).toBe("");
      expect(await geometry()).toEqual(before);
      await expect(pageNumbers(page)).toHaveText(reviewed);
      expect(await spreadStart()).toBe(start);

      await previous.click();
      await expect(resume).toBeVisible();
      await readTo(page, 2);
      await expect(page).toHaveURL(/\/read\/2$/);
      await expect(article(page)).toContainText("Document Two");
      await expect(resume).toBeVisible();
      await expect
        .poll(() => liveStatus.textContent())
        .toBe("Temporary navigation");
      expect(await geometry()).toEqual(before);
      await resume.click();
      await expect(page).toHaveURL(/\/read\/1$/);
      await expect(progress).toBeVisible();
      await expect.poll(() => spreadStart()).toBe(start);
      await expect.poll(() => liveStatus.textContent()).toBe("");
      expect(await geometry()).toEqual(before);
    });
  }
}

test("reading progress has a slim contrasting track and readable labels in every theme", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  const progress = nav(page).getByRole("progressbar");
  await expect(progress).toBeVisible();
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { root } = await session.send("DOM.getDocument");
  const { nodeId } = await session.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "progress",
  });
  // Chromium exposes the rendered progress pseudo-elements through its UA shadow tree.
  const { node } = await session.send("DOM.describeNode", {
    nodeId,
    depth: -1,
    pierce: true,
  });
  const bar = node.shadowRoots?.[0].children?.[0].children?.[0];
  const value = bar?.children?.[0];
  if (!bar || !value) throw new Error("Missing native progress track or fill");
  const { nodeIds } = await session.send(
    "DOM.pushNodesByBackendIdsToFrontend",
    { backendNodeIds: [bar.backendNodeId, value.backendNodeId] },
  );
  async function background(id: number) {
    const { computedStyle } = await session.send(
      "CSS.getComputedStyleForNode",
      { nodeId: id },
    );
    const color = computedStyle.find(({ name }) => name === "background-color");
    if (!color) throw new Error("Missing progress background color");
    return color.value;
  }
  for (const theme of ["Light", "Dark", "Sepia"]) {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("radio", { name: theme }).check();
    await page.getByRole("button", { name: "Close" }).click();
    const height = (await boxOf(progress)).height;
    expect(height).toBeGreaterThanOrEqual(3);
    expect(height).toBeLessThanOrEqual(4);
    const colors = {
      foreground: await background(nodeIds[1]),
      background: await background(nodeIds[0]),
    };
    expect(
      await controlContrast(progress, colors),
      theme,
    ).toBeGreaterThanOrEqual(3);
    expect(
      await controlContrast(pageNumbers(page)),
      theme,
    ).toBeGreaterThanOrEqual(4.5);
    expect(colors.foreground, theme).toBe(
      theme === "Dark" ? "rgb(145, 171, 196)" : "rgb(74, 103, 131)",
    );
    await expect(pageNumbers(page)).toHaveCSS("font-size", "12px");
  }
  await session.detach();
});

test("progress stays centered and footer controls stay aligned through turns and re-layout", async ({
  page,
}) => {
  await openBook(page);
  const previous = nav(page).getByRole("button", { name: "Previous" });
  const next = nav(page).getByRole("button", { name: "Next" });
  const progress = nav(page).getByRole("progressbar");
  async function geometry(width: number) {
    await expect(progress).toBeVisible();
    const footer = await boxOf(nav(page));
    const group = await boxOf(progress.locator(".."));
    const label = await boxOf(pageNumbers(page));
    const bar = await boxOf(progress);
    const buttons = [await boxOf(previous), await boxOf(next)];
    expect(footer.x).toBeGreaterThanOrEqual(0);
    expect(footer.x + footer.width).toBeLessThanOrEqual(width);
    for (const box of [...buttons, group, label, bar]) {
      expect(box.x).toBeGreaterThanOrEqual(footer.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(
        footer.x + footer.width + 1,
      );
      expect(box.y).toBeGreaterThanOrEqual(footer.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(
        footer.y + footer.height + 1,
      );
      expect(box.y + box.height).toBeLessThanOrEqual(800);
    }
    expect(buttons[0].x + buttons[0].width).toBeLessThanOrEqual(group.x);
    expect(group.x + group.width).toBeLessThanOrEqual(buttons[1].x);
    if (width >= 900) {
      for (const box of [group, label, bar]) {
        expect(
          Math.abs(box.x + box.width / 2 - (footer.x + footer.width / 2)),
        ).toBeLessThanOrEqual(1);
      }
    }
    return buttons;
  }
  for (const width of [768, 900, 1280, 375]) {
    await resize(page, { width, height: 800 });
    const before = await geometry(width);
    const shown = await pageNumbers(page).textContent();
    await next.click();
    await expect(pageNumbers(page)).not.toHaveText(shown ?? "");
    expect(await geometry(width)).toEqual(before);
    await previous.click();
    await expect(pageNumbers(page)).toHaveText(shown ?? "");
    await nav(page)
      .getByRole("button", { name: "Continue reading here" })
      .click();
    const { total } = await numbers(page);
    await page.getByRole("button", { name: "Settings" }).click();
    for (let i = 0; i < 3; i++) {
      await page.getByRole("button", { name: "Increase font size" }).click();
    }
    await page.getByRole("button", { name: "Close" }).click();
    await expect
      .poll(async () => (await numbers(page)).total)
      .toBeGreaterThan(total);
    expect(await geometry(width)).toEqual(before);
  }
});

test("page numbers count the spread's pages and move with each turn", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await expect(pageNumbers(page)).toHaveText(/^1–2 \/ \d+$/);
  const before = await numbers(page);
  const progress = nav(page).getByRole("progressbar", {
    name: "Estimated reading progress",
  });
  await expect(progress).toHaveAccessibleDescription(hint);
  await expect(progress).toHaveAttribute("value", String(before.last));
  await expect(progress).toHaveAttribute("max", String(before.total));
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().endsWith("/position"),
  );
  await nav(page).getByRole("button", { name: "Next" }).click();
  await expect(pageNumbers(page)).toHaveText(/^3–4 \/ \d+$/);
  const after = await numbers(page);
  expect(after.total).toBeGreaterThanOrEqual(before.total - 2);
  await expect(progress).toHaveAttribute("value", String(after.last));
  await expect(progress).toHaveAttribute("max", String(after.total));
  const response = await saved;
  expect(response.ok()).toBe(true);
  const positionURL = response.url();
  const locator = await (await page.request.get(positionURL)).json();
  const left = await article(page).evaluate((el) => el.scrollLeft);
  await progress.click();
  expect(await article(page).evaluate((el) => el.scrollLeft)).toBe(left);
  await page.getByRole("link", { name: "My Bookshelf" }).click();
  await resumeBook(page, bookshelfBook(page, new RegExp(title)));
  await expect(pageNumbers(page)).toHaveText(/^3–4 \/ \d+$/);
  expect(await (await page.request.get(positionURL)).json()).toEqual(locator);
});

test("reading forward, the next document's first page follows the last page shown", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  let last = 0;
  for (let turns = 0; turns < 60; turns++) {
    const shown = await numbers(page);
    expect(shown.last).toBeLessThanOrEqual(shown.total);
    last = shown.last;
    const previous = await pageNumbers(page).textContent();
    await nav(page).getByRole("button", { name: "Next" }).click();
    if (/\/read\/2$/.test(page.url())) {
      break;
    }
    await expect(pageNumbers(page)).not.toHaveText(previous ?? "");
  }
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  await expect(pageNumbers(page)).toHaveText(
    new RegExp(`^${last + 1}–${last + 2} / \\d+$`),
  );
});

test("resizing to one page and a larger font change the numbers", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  const wide = await numbers(page);
  expect(wide.last).toBe(wide.first + 1);

  // A phone shows one page, narrower than the text width: more pages.
  await resize(page, { width: 390, height: 800 });
  await expect(pageNumbers(page)).toHaveText(/^1 \/ \d+$/);
  const narrow = await numbers(page);
  expect(narrow.total).toBeGreaterThan(wide.total);

  await page.getByRole("button", { name: "Settings" }).click();
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "Increase font size" }).click();
  }
  await expect
    .poll(async () => (await numbers(page)).total)
    .toBeGreaterThan(narrow.total);
});

for (const size of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`page numbers sit below the article without covering it at ${size.width} px`, async ({
    page,
  }) => {
    await openBook(page);
    await resize(page, size);
    await expect(pageNumbers(page)).toBeVisible();
    const text = await article(page).boundingBox();
    const indicator = await pageNumbers(page).boundingBox();
    expect(text && indicator).toBeTruthy();
    if (text && indicator) {
      expect(indicator.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      expect(indicator.y + indicator.height).toBeLessThanOrEqual(size.height);
    }
  });
}

// Turns Next until the address names document n.
async function readTo(page: Page, n: number) {
  for (let turns = 0; turns < 120; turns++) {
    if (new RegExp(`/read/${n}$`).test(page.url())) {
      return;
    }
    await nav(page).getByRole("button", { name: "Next" }).click();
  }
  throw new Error(`never reached document ${n}`);
}

// A late-loading picture in the shown document: the controller re-lays it
// out as it does for a real load event.
async function lateImageLoad(page: Page, append?: string) {
  await article(page).evaluate((el, html) => {
    if (html) {
      const pre = document.createElement("pre");
      pre.textContent = html;
      el.append(pre);
    }
    const img = document.createElement("img");
    img.alt = "";
    el.prepend(img);
    img.dispatchEvent(new Event("load"));
  }, append);
  await settleSpread(page);
}

test("a picture loading late keeps the counts of documents read before", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(article(page)).toContainText("Document Three");
  // The last document's only page is the book's last page.
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  const final = await numbers(page);
  expect(final.last).toBe(final.total);
  const before = await pageNumbers(page).textContent();
  await lateImageLoad(page);
  await expect(pageNumbers(page)).toHaveText(before ?? "");
});

test("a document ending with a wide pre counts only the pages it shows", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(article(page)).toContainText("Document Three");
  // One line far wider than a page: its box scrolls inside its column.
  await lateImageLoad(page, `${"wide ".repeat(400)}end`);
  // The last document's only page is the book's last page.
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
});

test("the scroll layout shows no page numbers", async ({ page }) => {
  await openBook(page, "scroll");
  await expect(nav(page)).toBeVisible();
  await expect(pageNumbers(page)).toHaveCount(0);
  await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
});

test("changing Repeated lines keeps measured document counts on the next turn", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 1280, height: 800 });
  await readTo(page, 3);
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  await nav(page).getByRole("button", { name: "Previous" }).click();
  await expect(page).toHaveURL(/\/read\/2$/);
  await expect(article(page)).toContainText("Document Two");
  const before = await numbers(page);
  expect(before.last).toBe(before.total - 1);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Increase repeated lines" }).click();
  await expect(page.getByRole("status", { name: "Repeated lines" })).toHaveText(
    "2",
  );
  await page.getByRole("button", { name: "Close" }).click();
  await nav(page).getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/\/read\/3$/);
  await expect(pageNumbers(page)).toHaveText(
    `${before.total} / ${before.total}`,
  );
  expect((await numbers(page)).total).toBe(before.total);
});

test("spread changes update the range and forget measured documents", async ({
  page,
}) => {
  await openBook(page);
  await resize(page, { width: 960, height: 800 });
  await page.getByRole("button", { name: "Settings" }).click();
  for (let i = 0; i < 5; i++) {
    await page.getByRole("button", { name: "Increase text width" }).click();
  }
  const auto = await numbers(page);
  expect(auto.first).toBe(auto.last);
  const spread = page.getByRole("group", { name: "Spread" });
  await spread.getByRole("radio", { name: "Two pages" }).check();
  await expect(pageNumbers(page)).toHaveText(/^1–2 \/ \d+$/);
  await expect
    .poll(async () => (await numbers(page)).total)
    .toBeGreaterThan(auto.total);
  await page.getByRole("button", { name: "Close" }).click();
  await readTo(page, 3);
  await expect(pageNumbers(page)).toHaveText(/^(\d+) \/ \1$/);
  const footerBefore = await nav(page).boundingBox();
  const articleBefore = await article(page).boundingBox();
  await page.getByRole("button", { name: "Settings" }).click();
  await spread.getByRole("radio", { name: "Single page" }).check();
  // This short document cannot supply a ratio on its own. Previously
  // measured documents must be forgotten even when their page counts were known.
  await expect(pageNumbers(page)).toHaveCount(0);
  await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "Close" }).click();
  expect((await nav(page).boundingBox())?.height).toBe(footerBefore?.height);
  expect((await article(page).boundingBox())?.height).toBe(
    articleBefore?.height,
  );
});

for (const scenario of ["success", "failure", "resize"] as const) {
  test(`indicators disappear during document navigation (${scenario})`, async ({
    page,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => {
      if (/\/package\/.*\.xhtml$/.test(request.url()))
        requested.push(request.url());
    });
    await openBook(page);
    await resize(page, { width: 1280, height: 800 });
    await expect(pageNumbers(page)).toBeVisible();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const target = scenario === "resize" ? "three" : "two";
    await page.route(`**/text/${target}.xhtml`, async (route) => {
      await held;
      if (scenario === "failure") await route.fulfill({ status: 500 });
      else await route.continue();
    });
    try {
      if (scenario === "resize") {
        await page.getByRole("button", { name: "Contents" }).click();
        await page.getByRole("link", { name: "Three", exact: true }).click();
      } else {
        await readTo(page, 2);
      }
      await expect(
        page.getByRole("status").filter({ hasText: "Loading…" }),
      ).toBeVisible();
      await expect(pageNumbers(page)).toHaveCount(0);
      await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
      expect(requested).toHaveLength(2);
      if (scenario === "resize") {
        await resize(page, { width: 390, height: 800 });
      }
    } finally {
      release();
    }
    if (scenario === "resize") {
      await expect(article(page)).toContainText("Document Three");
      await expect(
        nav(page).getByRole("button", { name: "Next" }),
      ).toBeDisabled();
      await settleSpread(page);
      await expect(pageNumbers(page)).toHaveCount(0);
      await expect(nav(page).getByRole("progressbar")).toHaveCount(0);
    } else if (scenario === "failure") {
      await expect(page).toHaveURL(/\/read\/1$/);
      await expect(article(page)).toContainText("Document One");
      await numbers(page);
      await expect(nav(page).getByRole("progressbar")).toBeVisible();
    } else {
      await expect(article(page)).toContainText("Document Two");
      await numbers(page);
    }
    expect(requested).toHaveLength(2);
  });
}
