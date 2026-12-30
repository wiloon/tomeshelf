import path from "node:path";
import { test as base, expect } from "@playwright/test";
import { bookshelfBook, resumeBook } from "./reader-book";
import { startServer, type TestServer } from "./server";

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

for (const width of [390, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("account menu supports pointer and keyboard in the library and reader", async ({
      page,
    }) => {
      await page.request.post("/api/setup", {
        data: { username: "reader", password: "reader password" },
      });
      await page.goto("/");
      const button = page.getByRole("button", { name: "reader", exact: true });
      const menu = page.getByRole("menu");
      const signOut = page.getByRole("menuitem", { name: "Sign out" });
      await expect(
        page.locator("main").getByRole("heading").first(),
      ).toHaveText("My Bookshelf");
      await expect(page.getByText(/Signed in as/)).toHaveCount(0);
      await expect(button).toHaveAttribute("aria-haspopup", "menu");
      await button.click();
      await expect(signOut).toBeFocused();
      await page
        .getByRole("heading", { name: "Tomeshelf", exact: true })
        .click();
      await expect(menu).toBeHidden();
      await expect(button).toBeFocused();
      for (const key of ["Enter", "Space", "ArrowDown"]) {
        await button.focus();
        await button.press(key);
        await expect(button).toHaveAttribute("aria-expanded", "true");
        await expect(signOut).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        await expect(button).toBeFocused();
      }
      await button.press("Enter");
      await page.keyboard.press("Tab");
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeHidden();
      await page
        .getByLabel("Import an EPUB")
        .setInputFiles(
          path.resolve(import.meta.dirname, "../../testdata/books/reader.epub"),
        );
      await resumeBook(page, bookshelfBook(page, /A Hand-Made Reading Book/));
      await expect(page.locator("article#tomeshelf-content")).toBeVisible();
      await expect(button).toBeVisible();
      await button.focus();
      await button.press("Enter");
      await expect(signOut).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/signin$/);
      await expect(button).toHaveCount(0);
    });

    test("administrator manages members", async ({
      page,
      browser,
      baseURL,
    }) => {
      await page.request.post("/api/setup", {
        data: { username: "admin", password: "admin password" },
      });
      await page.goto("/");
      await page.getByRole("button", { name: "admin", exact: true }).click();
      await page.keyboard.press("ArrowUp");
      await expect(
        page.getByRole("menuitem", { name: "Manage accounts" }),
      ).toBeFocused();
      await page.keyboard.press("Enter");
      const panel = page.getByRole("dialog", { name: "Manage accounts" });
      const create = async (username: string) => {
        await panel.getByLabel("Username").fill(username);
        await panel
          .getByLabel("Password", { exact: true })
          .fill("old password");
        await panel.getByRole("button", { name: "Create member" }).click();
      };
      const row = (name: string) =>
        panel.getByRole("listitem").filter({ hasText: name });
      await expect(row("admin").getByRole("button")).toHaveCount(0);
      for (const name of ["alice", "bob"]) {
        await create(name);
        await expect(panel.getByRole("status")).toHaveText("Member created.");
        await expect(row(name)).toContainText("Enabled");
      }
      await create("alice");
      await expect(panel.getByRole("alert")).toContainText(
        "username already exists",
      );
      await expect(row("alice")).toHaveCount(1);
      await expect(panel.getByRole("status")).toHaveCount(0);
      const member = await browser.newContext({ baseURL });
      try {
        const login = (password: string) =>
          member.request.post("/api/session", {
            data: { username: "alice", password },
          });
        expect((await login("old password")).status()).toBe(204);
        const memberPage = await member.newPage();
        await memberPage.goto("/");
        await memberPage
          .getByRole("button", { name: "alice", exact: true })
          .click();
        await expect(
          memberPage.getByRole("menuitem", { name: "Manage accounts" }),
        ).toHaveCount(0);
        const endpoint = "/api/admin/accounts";
        for (const [method, suffix] of [
          ["GET", ""],
          ["POST", ""],
          ["PUT", "/2/password"],
          ["POST", "/2/disable"],
          ["POST", "/2/enable"],
        ]) {
          expect(
            (
              await member.request.fetch(endpoint + suffix, { method })
            ).status(),
          ).toBe(403);
        }
        const reset = async (accept: boolean) => {
          await row("alice")
            .getByRole("button", { name: "Reset password" })
            .click();
          await panel.getByLabel("New password").fill("new password");
          await panel
            .getByRole("button", { name: accept ? "Confirm reset" : "Cancel" })
            .click();
        };
        await reset(false);
        expect((await login("old password")).status()).toBe(204);
        await reset(true);
        await expect(panel.getByRole("status")).toHaveText("Password reset.");
        expect((await member.request.get("/api/me")).status()).toBe(401);
        expect((await login("old password")).status()).toBe(401);
        expect((await login("new password")).status()).toBe(204);
        await row("alice").getByRole("button", { name: "Disable" }).click();
        await panel.getByRole("button", { name: "Cancel" }).press("Enter");
        await expect(row("alice")).toContainText("Enabled");
        expect((await member.request.get("/api/me")).status()).toBe(200);
        await row("alice").getByRole("button", { name: "Disable" }).click();
        await panel.getByRole("button", { name: "Confirm disable" }).click();
        await expect(panel.getByRole("status")).toHaveText("Member disabled.");
        await expect(row("alice")).toContainText("Disabled");
        expect((await member.request.get("/api/me")).status()).toBe(401);
        expect((await login("new password")).status()).toBe(401);
        await page.route("**/api/admin/accounts/2/enable", (route) =>
          route.abort(),
        );
        await row("alice").getByRole("button", { name: "Re-enable" }).click();
        await expect(panel.getByRole("alert")).toBeVisible();
        await expect(panel.getByRole("status")).toHaveCount(0);
        await expect(row("alice")).toContainText("Disabled");
        await page.unroute("**/api/admin/accounts/2/enable");
        await row("alice").getByRole("button", { name: "Re-enable" }).click();
        await expect(panel.getByRole("status")).toHaveText(
          "Member re-enabled.",
        );
        await expect(row("alice")).toContainText("Enabled");
        expect((await login("new password")).status()).toBe(204);
        expect(
          await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      } finally {
        await member.close();
      }
      await panel.getByRole("button", { name: "Close" }).click();
      await page.route("**/api/me", (route) =>
        route.fulfill({ json: { username: "admin" } }),
      );
      await page.reload();
      await page.getByRole("button", { name: "admin", exact: true }).click();
      await expect(
        page.getByRole("menuitem", { name: "Manage accounts" }),
      ).toHaveCount(0);
    });

    test("sign-in says so when the server cannot be reached", async ({
      page,
    }) => {
      await page.request.post("/api/setup", {
        data: { username: "reader", password: "reader password" },
      });
      await page.request.delete("/api/session");
      await page.route("**/api/session", (route) =>
        route.request().method() === "POST" ? route.abort() : route.continue(),
      );
      await page.goto("/signin");
      await page.getByLabel("Username").fill("reader");
      await page.getByLabel("Password").fill("reader password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(
        page.getByText("Tomeshelf could not be reached. Please try again.", {
          exact: true,
        }),
      ).toBeVisible();
    });

    test("long username and sign-out error fit a single-line header", async ({
      page,
    }) => {
      const username = "u".repeat(200);
      await page.request.post("/api/setup", {
        data: { username, password: "reader password" },
      });
      await page.goto("/");
      const button = page.getByRole("button", { name: username, exact: true });
      const headerHeight = await page
        .locator("header")
        .evaluate((el) => el.clientHeight);
      await expect(button).toBeVisible();
      await page.route("**/api/session", (route) =>
        route.fulfill({ status: 500 }),
      );
      await button.click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await expect(page.getByRole("menu").getByRole("alert")).toHaveText(
        "Could not sign out (500). Please try again.",
      );
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);
      expect(
        await page.locator("header").evaluate((el) => el.clientHeight),
      ).toBe(headerHeight);
      expect(headerHeight).toBeLessThan(70);
      expect(
        await button.evaluate((el) => el.scrollWidth > el.clientWidth),
      ).toBe(true);
    });
  });
}

test("switching members on one page keeps reading state personal", async ({
  page,
}) => {
  await page.request.post("/api/setup", {
    data: { username: "admin", password: "admin password" },
  });
  for (const username of ["alice", "bob"]) {
    expect(
      (
        await page.request.post("/api/admin/accounts", {
          data: { username, password: "member password" },
        })
      ).status(),
    ).toBe(201);
  }
  await page.goto("/");
  await page.evaluate(() => {
    document.documentElement.dataset.sessionTest = "same-page";
  });
  const switchTo = async (from: string, to: string) => {
    await page.getByRole("button", { name: from, exact: true }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.getByLabel("Username").fill(to);
    await page
      .getByLabel("Password")
      .fill(to === "admin" ? "admin password" : "member password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(
      page.getByRole("button", { name: to, exact: true }),
    ).toBeVisible();
  };
  const book = page
    .getByRole("list", { name: "All books" })
    .getByRole("link", { name: /A Hand-Made Reading Book/ });
  const article = page.locator("article#tomeshelf-content");
  const activity = page.getByRole("region", { name: "Continue reading" });
  const settings = page.getByRole("dialog", { name: "Reading settings" });
  const importBook = async () => {
    await page
      .getByLabel("Import an EPUB")
      .setInputFiles(
        path.resolve(import.meta.dirname, "../../testdata/books/reader.epub"),
      );
    await expect(book).toBeVisible();
  };
  const openSettings = async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(settings).toBeVisible();
  };
  await switchTo("admin", "alice");
  await importBook();
  await resumeBook(page, bookshelfBook(page, /A Hand-Made Reading Book/));
  await expect(article).toBeVisible();
  await openSettings();
  await settings.getByRole("radio", { name: "Scroll" }).check();
  await settings.getByRole("button", { name: "Increase font size" }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get("/api/settings")).json()).fontSize,
    )
    .toBe(19);
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Next" })
    .click();
  await expect(article).toContainText("Document Two");
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(activity).toBeVisible();
  const resume = await activity
    .getByRole("link", { name: "Resume", exact: true })
    .getAttribute("href");
  const positionPath = `/api/books/${resume?.split("/")[2]}/position`;
  const savedPosition = async () =>
    (await (await page.request.get(positionPath)).json()).href;
  await expect.poll(savedPosition).toBe("OEBPS/text/two.xhtml");
  const alicePosition = await savedPosition();
  await activity.getByRole("link", { name: "Resume", exact: true }).click();
  await expect(article).toHaveCSS("font-size", "19px");
  await expect(article).toContainText("Document Two");
  const aliceURL = page.url();
  await page.route(/\/api\/settings(?:\?.*)?$/, (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500 })
      : route.continue(),
  );
  await openSettings();
  await settings.getByRole("button", { name: "Increase font size" }).click();
  await expect(settings.getByText("Not saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.route("**/api/books/*/position", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500 })
      : route.continue(),
  );
  const failedPosition = page.waitForResponse(
    (response) =>
      response.url().endsWith("/position") && response.status() === 500,
  );
  await page
    .getByRole("navigation", { name: "Reading order" })
    .getByRole("link", { name: "Previous" })
    .click();
  await expect(article).toContainText("Document One");
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.getByRole("button", { name: "Continue reading here" }).click();
  await failedPosition;
  await switchTo("alice", "bob");
  await page.unroute(/\/api\/settings(?:\?.*)?$/);
  await page.unroute("**/api/books/*/position");
  const staleWrites: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "PUT" &&
      /\/api\/(settings|books\/[^/]+\/position)$/.test(request.url())
    )
      staleWrites.push(request.url());
  });
  await expect(activity).toHaveCount(0);
  await expect(book).toHaveCount(0);
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(book).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  await expect(activity).toHaveCount(0);
  expect(staleWrites).toEqual([]);
  expect((await page.request.get(positionPath)).status()).toBe(404);
  await book.click();
  await expect(article).toHaveCSS("font-size", "18px");
  await openSettings();
  await expect(settings.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(staleWrites.filter((url) => url.endsWith("/settings"))).toEqual([]);
  await settings.getByRole("radio", { name: "Scroll" }).check();
  await settings.getByRole("button", { name: "Decrease font size" }).click();
  await expect
    .poll(
      async () =>
        (await (await page.request.get("/api/settings")).json()).fontSize,
    )
    .toBe(17);
  await page.keyboard.press("Escape");
  await expect(article).toContainText("Document One");
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(activity).toBeVisible();
  await expect.poll(savedPosition).toBe("OEBPS/text/one.xhtml");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page
    .getByRole("button", { name: /More actions for A Hand-Made/ })
    .click();
  await page.route("**/api/bookshelf/*", (route) =>
    route.fulfill({ status: 500 }),
  );
  await page.getByRole("menuitem", { name: "Add to My Bookshelf" }).click();
  await expect(page.getByRole("alert")).toContainText("could not be added");
  await page.unroute("**/api/bookshelf/*");
  await page
    .getByRole("button", { name: /More actions for A Hand-Made/ })
    .click();
  await page.getByRole("menuitem", { name: "Add to My Bookshelf" }).click();
  await expect(page.getByRole("status")).toContainText("Added");
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(book).toBeVisible();
  await page
    .getByRole("button", { name: /More actions for A Hand-Made/ })
    .click();
  await page
    .getByRole("menuitem", { name: "Remove from My Bookshelf" })
    .click();
  // Hold Bob's successful response after the server removes his membership.
  let hold = () => {};
  const held = new Promise<void>((resolve) => {
    hold = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/books/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    hold();
    await released;
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await held;
  await switchTo("bob", "alice");
  await expect(book).toBeVisible();
  let finishRefresh = () => {};
  const refreshHeld = new Promise<void>((resolve) => {
    finishRefresh = resolve;
  });
  const refreshing = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/books") && request.method() === "GET",
  );
  await page.route("**/api/books", async (route) => {
    await refreshHeld;
    await route.continue();
  });
  release();
  await refreshing;
  await expect(book).toBeVisible();
  finishRefresh();
  await page.unroute("**/api/books");
  await expect(
    activity.getByRole("link", { name: "Resume", exact: true }),
  ).toHaveAttribute("href", resume ?? "missing");
  await activity.getByRole("link", { name: "Resume", exact: true }).click();
  await expect(article).toHaveCSS("font-size", "19px");
  await expect(page).toHaveURL(aliceURL);
  expect(await savedPosition()).toBe(alicePosition);
  await expect(page.locator("html")).toHaveAttribute(
    "data-session-test",
    "same-page",
  );
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  const actions = page.getByRole("button", {
    name: /More actions for A Hand-Made/,
  });
  await actions.click();
  await expect(
    page.getByRole("menuitem", { name: "Remove from Library" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await switchTo("alice", "bob");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await actions.click();
  await page.getByRole("menuitem", { name: "Add to My Bookshelf" }).click();
  await expect(page.getByRole("status")).toContainText("Added");
  await page.getByRole("link", { name: "My Bookshelf", exact: true }).click();
  await expect(book).toBeVisible();
  await switchTo("bob", "admin");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await actions.click();
  await page.getByRole("menuitem", { name: "Remove from Library" }).click();
  let deleted = () => {};
  const deletionHeld = new Promise<void>((resolve) => {
    deleted = resolve;
  });
  let deliver = () => {};
  const delivery = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  await page.route("**/api/library/books/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    deleted();
    await delivery;
    await route.fulfill({ response });
  });
  await page
    .getByRole("dialog", { name: "Remove from Library" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await deletionHeld;
  await switchTo("admin", "bob");
  await expect(
    page.getByText(
      "No books yet. Browse Library or import an EPUB to start reading.",
    ),
  ).toBeVisible();
  const refreshed = page.waitForResponse(
    (res) =>
      res.url().endsWith("/api/books") && res.request().method() === "GET",
  );
  deliver();
  expect((await refreshed).status()).toBe(200);
  await expect(page.getByText(/Removed .* from Library/)).toHaveCount(0);
  await expect(book).toHaveCount(0);
  await expect(activity).toHaveCount(0);
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByText("No books in Library yet.")).toBeVisible();
  await switchTo("bob", "alice");
  await expect(
    page.getByText(
      "No books yet. Browse Library or import an EPUB to start reading.",
    ),
  ).toBeVisible();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByText("No books in Library yet.")).toBeVisible();
  await importBook();
  expect(await savedPosition()).toBe(alicePosition);
  await book.click();
  await expect(article).toContainText("Document Two");
  await switchTo("alice", "bob");
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(book).toBeVisible();
  await actions.click();
  await expect(
    page.getByRole("menuitem", { name: "Remove from Library" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Add to My Bookshelf" }).click();
  await expect(page.getByRole("status")).toContainText("Added");
  expect(await savedPosition()).toBe("OEBPS/text/one.xhtml");
  await book.click();
  await expect(article).toContainText("Document One");
});
