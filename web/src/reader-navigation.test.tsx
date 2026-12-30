import { createBrowserHistory } from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";

// One column exhausts a turn out of the document, which the cross-document
// tests rely on. A test that stays inside the document raises the count.
const spreadColumns = vi.hoisted(() => ({ count: 1 }));
vi.mock("./spread-layout", () => {
  return {
    createSpreadLayout: () => {
      let column = 0;
      const lines = () =>
        Array.from({ length: spreadColumns.count }, (_, index) => ({
          start: index * 20,
          end: index * 20 + 10,
          col: index,
          top: 0,
        }));
      const inRange = (
        c0: number,
        c1: number,
        limit = Number.POSITIVE_INFINITY,
      ) =>
        lines()
          .filter((line) => line.col >= c0 && line.col <= c1)
          .slice(0, limit);
      return {
        show: (start: { key: number } | null) => {
          column = start
            ? (lines().find((line) => line.start === start.key)?.col ?? 0)
            : 0;
        },
        removeMarker: () => {},
        clearScrollEnd: () => {},
        lines: inRange,
        keyOf: () => 0,
        textPoint: () => null,
        get column() {
          return column;
        },
        hasMarker: () => false,
        visible: () => inRange(column, column),
        lastVisible: () => inRange(column, column).at(-1) ?? null,
        after: () => inRange(column + 1, 99, 1)[0] ?? null,
        before: () => null,
        columnAt: (x: number) => Math.max(0, Math.floor(x / 100)),
      };
    },
  };
});

import { App } from "./app";
import type { ReadingExcerpt } from "./excerpts-api";
import { createExcerptDeparture } from "./excerpts-page";
import {
  type NavigationReport,
  setNavigationIntent,
  subscribeNavigationReports,
  takeNavigationIntent,
} from "./navigation-intent";
import { stashPendingRestore } from "./pending-restore";
import { createAppRouter } from "./router";
import { defaultSettings, type Layout } from "./settings";

// jsdom does not measure layout. Empty boxes let arrival run without a
// locator, and give the pages controller no following line so Next leaves
// the document.
const emptyBox = new DOMRect(0, 0, 0, 0);
const rangeProto = Range.prototype as Range & {
  getBoundingClientRect?: () => DOMRect;
  getClientRects?: () => DOMRectList;
};
rangeProto.getBoundingClientRect = () => emptyBox;
rangeProto.getClientRects = () => [] as unknown as DOMRectList;
HTMLElement.prototype.scrollIntoView = () => {};
if (!document.fonts) {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: {
      addEventListener() {},
      removeEventListener() {},
    },
  });
}

const book = "book";
const read = (n: number) => `/books/${book}/read/${n}`;

const documents: Record<string, string> = {
  "/text/one.xhtml": [
    "<p>Document One</p>",
    '<a href="two.xhtml#second-target">To two</a>',
    '<a href="two.xhtml#missing">To missing</a>',
    '<p id="shared">Shared in one</p>',
    '<a href="two.xhtml#shared">To shared</a>',
    '<a href="#tomeshelf-content">Jump chrome</a>',
    '<p id="local-target">Local target</p>',
    '<a href="#local-target">Jump local</a>',
    '<p id="other-target">Other target</p>',
    '<a href="#other-target">Jump other</a>',
  ].join(""),
  "/text/two.xhtml":
    '<p id="second-target">Document Two</p><p id="shared">Shared in two</p>',
  "/text/three.xhtml": "<p>Document Three</p>",
};

const manifest = {
  metadata: { title: "Reading Book" },
  readingOrder: [
    { href: "text/one.xhtml", title: "One" },
    { href: "text/two.xhtml", title: "Two" },
    { href: "text/three.xhtml", title: "Three" },
  ],
  toc: [
    { href: "text/one.xhtml", title: "One" },
    { href: "text/two.xhtml#second-target", title: "Two" },
    { href: "text/three.xhtml", title: "Three" },
  ],
};

// jsdom has no dialog methods. Opening Contents uses them.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(
    this: HTMLDialogElement,
  ) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function closeDialog(
    this: HTMLDialogElement,
  ) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
}

const stops: Array<() => void> = [];
let closeMounted: (() => void) | null = null;
let failManifest = false;
type TestHistory = {
  href: string;
  progression: number;
  source?: string;
  writeOrder?: number;
}[];
let appRouter: ReturnType<typeof createAppRouter>;
let historyOwner = "reader";
let bookmarkAPI:
  | ((url: string, init?: RequestInit) => Response | Promise<Response>)
  | undefined;
let waitForHistory: Promise<void> | undefined;
let failHistory = false;
let retentionEvidence = true;
let retentionSave: (() => Response | Promise<Response>) | undefined;
let positionResponse: (() => Response | Promise<Response>) | undefined;

const failedDocuments = new Set<string>();
let holdPath: string | null = null;
let releaseHeld: (() => void) | null = null;

afterEach(() => {
  closeMounted?.();
  closeMounted = null;
  for (const stop of stops) stop();
  stops.length = 0;
  failManifest = false;
  historyOwner = "reader";
  bookmarkAPI = undefined;
  waitForHistory = undefined;
  failHistory = false;
  retentionEvidence = true;
  retentionSave = undefined;
  positionResponse = undefined;
  failedDocuments.clear();
  releaseHeld?.();
  releaseHeld = null;
  holdPath = null;
  spreadColumns.count = 1;
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  setNavigationIntent("move", window.location.href);
  takeNavigationIntent();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reports(): NavigationReport[] {
  const list: NavigationReport[] = [];
  stops.push(subscribeNavigationReports((report) => list.push(report)));
  return list;
}

function installFetch(
  layout: Layout,
  history?: TestHistory,
  source?: { excerpts: ReadingExcerpt[]; position: Promise<Response> },
) {
  let releaseSettings!: () => void;
  const settingsGate = new Promise<void>((resolve) => {
    releaseSettings = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/bookmarks"))
        return bookmarkAPI?.(url, init) ?? new Response(null, { status: 500 });
      const otherBook = url.startsWith("/api/books/other-book/");
      if (otherBook) url = url.replace("/other-book/", `/${book}/`);
      const method = init?.method ?? "GET";
      if (url === "/api/me") {
        return Response.json({
          username: historyOwner,
          role: "reader",
          privateHistory: history !== undefined,
          ...(bookmarkAPI ? { privateBookmarks: true } : {}),
          ...(source ? { privateExcerpts: true } : {}),
        });
      }
      if (url.startsWith(`/api/books/${book}/excerpts?`))
        return Response.json(source?.excerpts ?? []);
      if (url.startsWith(`/api/books/${book}/history/retention`)) {
        if (method === "PUT")
          return retentionSave?.() ?? new Response(null, { status: 204 });
        const expected = new URL(url, window.location.origin).searchParams.get(
          "expectedAccount",
        );
        const original = !otherBook && expected === "reader";
        if (original) await waitForHistory;
        return Response.json({
          limit: original ? 100 : 42,
          ...(retentionEvidence ? { account: expected } : {}),
        });
      }
      if (url.startsWith(`/api/books/${book}/history?`)) {
        if (otherBook || url.endsWith("=other")) return Response.json([]);
        await waitForHistory;
        if (failHistory) return new Response(null, { status: 500 });
        return Response.json(
          history?.map(({ href, progression, writeOrder }, i) => ({
            locator: { href: `text/${href}.xhtml`, locations: { progression } },
            writeOrder: writeOrder ?? i + 1,
            acceptedAt: "2026-01-01T00:00:00Z",
            source: "page-turn",
          })),
        );
      }
      if (url === `/api/books/${book}/history` && method === "POST") {
        const body = JSON.parse(String(init?.body));
        history?.push({
          href: body.href.split("/").at(-1).replace(".xhtml", ""),
          progression: body.locations.progression,
          source: body.source,
        });
        return new Response(null, { status: 204 });
      }
      if (url.startsWith("/api/settings")) {
        if (method === "PUT") return new Response(null, { status: 204 });
        releaseSettings();
        return Response.json({ ...defaultSettings, layout });
      }
      if (url === `/api/books/${book}/position`) {
        if (method === "PUT") return new Response(null, { status: 204 });
        return (
          positionResponse?.() ??
          source?.position.then((response) => response.clone()) ??
          new Response(null, { status: 404 })
        );
      }
      if (url === `/api/books/${book}/manifest`) {
        if (failManifest) return new Response(null, { status: 500 });
        return Response.json(manifest);
      }
      if (url.startsWith(`/api/books/${book}/package`)) {
        // Let the saved layout win the race with the document, so a scroll
        // test never mounts the default pages controller.
        await settingsGate;
        await new Promise((resolve) => setTimeout(resolve, 0));
        const path = new URL(url, "http://reader.invalid").pathname.replace(
          `/api/books/${book}/package`,
          "",
        );
        if (failedDocuments.has(path)) {
          return new Response(null, { status: 500 });
        }
        if (holdPath !== null && path === holdPath) {
          await new Promise<void>((resolve) => {
            releaseHeld = resolve;
          });
        }
        const html = documents[path];
        if (html === undefined) return new Response(null, { status: 404 });
        return new Response(html, {
          headers: { "Content-Type": "application/xhtml+xml" },
        });
      }
      return new Response(`unexpected ${method} ${url}`, { status: 500 });
    }),
  );
}

function open(layout: Layout, n = 1, entries?: TestHistory) {
  window.history.replaceState(null, "", read(n));
  installFetch(layout, entries);
  mountApp();
}

function mountApp(strict = false) {
  const history = createBrowserHistory();
  appRouter = createAppRouter(history);
  const app = <App router={appRouter} />;
  const view = render(strict ? <StrictMode>{app}</StrictMode> : app);
  closeMounted = () => {
    view.unmount();
    history.destroy();
  };
}

test("opens an exact excerpt source in Strict Mode after the resume lookup", async () => {
  let releasePosition!: (response: Response) => void;
  const position = new Promise<Response>((resolve) => {
    releasePosition = resolve;
  });
  installFetch("scroll", undefined, {
    position,
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });
  const { highlights, scroll } = stubExcerptGeometry(
    (range) => new DOMRect(0, range.startOffset === 9 ? 120 : 0, 10, 16),
  );

  window.history.replaceState(null, "", `/books/${book}/excerpts`);
  mountApp(true);
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Loading…");
  expect(screen.queryByText("Document Two")).toBeNull();
  expect(window.location.pathname).toBe(read(2));

  await act(() =>
    releasePosition(
      Response.json({ href: "text/one.xhtml", locations: { progression: 0 } }),
    ),
  );
  await screen.findByText("Temporary navigation");
  await waitFor(() => {
    const [range] = highlights.get("tomeshelf-excerpt") ?? [];
    expect(range?.toString()).toBe("Two");
    expect(range?.startContainer.isConnected).toBe(true);
  });
  expect(scroll).toHaveBeenLastCalledWith({ top: 120, behavior: "instant" });
  expect(window.location.pathname).toBe(read(2));
});

function stubExcerptGeometry(
  rectForRange: (range: Range) => DOMRect = () => new DOMRect(0, 10, 10, 16),
) {
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
  vi.stubGlobal(
    "Highlight",
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  vi.spyOn(rangeProto, "getBoundingClientRect").mockImplementation(function (
    this: Range,
  ) {
    return rectForRange(this);
  });
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  return { highlights, scroll };
}

test("records jump-departure and jump-arrival from the reader Excerpts link", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/one.xhtml",
        locations: {
          progression: 0,
          cssSelector: '[data-tomeshelf-block="1"]',
          characterOffset: 0,
        },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  window.history.replaceState(null, "", read(1));
  mountApp();
  await screen.findByText("Document One");
  fireEvent.click(screen.getByRole("link", { name: "Excerpts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Temporary navigation");

  await waitFor(() => {
    expect(recorded).toEqual([
      { href: "one", progression: 1, source: "jump-departure" },
      { href: "two", progression: 1, source: "jump-arrival" },
    ]);
  });
});

test("captures settled departure from the reader Excerpts link while position is pending", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  let releasePosition!: (response: Response) => void;
  const position = new Promise<Response>((resolve) => {
    releasePosition = resolve;
  });
  installFetch("scroll", recorded, {
    position,
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  window.history.replaceState(null, "", read(1));
  mountApp();
  await screen.findByText("Document One");
  fireEvent.click(screen.getByRole("link", { name: "Excerpts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  releasePosition(
    Response.json({
      href: "text/one.xhtml",
      locations: {
        progression: 0,
        cssSelector: '[data-tomeshelf-block="1"]',
        characterOffset: 0,
      },
    }),
  );
  await screen.findByText("Temporary navigation");

  await waitFor(() => {
    expect(recorded).toEqual([
      { href: "one", progression: 1, source: "jump-departure" },
      { href: "two", progression: 1, source: "jump-arrival" },
    ]);
  });
});

test("ignores excerpt departure copied from another tab's history state", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/one.xhtml",
        locations: { progression: 0 },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  window.history.replaceState(
    {
      __TSR_key: "copied-tab",
      key: "copied-tab",
      excerptDeparture: {
        tabId: "other-tab",
        account: "reader",
        bookId: book,
        locator: {
          href: "text/one.xhtml",
          locations: {
            progression: 0,
            cssSelector: '[data-tomeshelf-block="1"]',
            characterOffset: 0,
          },
        },
      },
    },
    "",
    `/books/${book}/excerpts`,
  );
  mountApp();
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Temporary navigation");

  await waitFor(() => {
    expect(recorded).toEqual([
      { href: "two", progression: 1, source: "jump-arrival" },
    ]);
  });
});

test("skips history for a known no-op excerpt jump from the reader", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/one.xhtml",
        locations: {
          progression: 0,
          cssSelector: '[data-tomeshelf-block="1"]',
          characterOffset: 0,
        },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/one.xhtml",
        text: "Document One",
        range: {
          start: { block: 1, offset: 0 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  window.history.replaceState(null, "", read(1));
  mountApp();
  await screen.findByText("Document One");
  fireEvent.click(screen.getByRole("link", { name: "Excerpts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Temporary navigation");
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(recorded).toEqual([]);
});

test("records jump-arrival alone without a valid scoped departure", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/one.xhtml",
        locations: { progression: 0 },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  window.history.replaceState(
    {
      __TSR_key: "other-account",
      key: "other-account",
      excerptDeparture: createExcerptDeparture("other", book, {
        href: "text/one.xhtml",
        locations: {
          progression: 0,
          cssSelector: '[data-tomeshelf-block="1"]',
          characterOffset: 0,
        },
      }),
    },
    "",
    `/books/${book}/excerpts`,
  );
  mountApp();
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Temporary navigation");

  await waitFor(() => {
    expect(recorded).toEqual([
      { href: "two", progression: 1, source: "jump-arrival" },
    ]);
  });
});

test("writes no history when an excerpt jump fails or is cancelled while loading", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  const seen = reports();
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/one.xhtml",
        locations: {
          progression: 0,
          cssSelector: '[data-tomeshelf-block="1"]',
          characterOffset: 0,
        },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Wrong text",
        range: {
          start: { block: 1, offset: 0 },
          end: { block: 1, offset: 10 },
        },
      },
      {
        id: 2,
        href: "text/three.xhtml",
        text: "Three",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 14 },
        },
      },
    ],
  });

  window.history.replaceState(null, "", read(1));
  mountApp();
  await screen.findByText("Document One");
  fireEvent.click(screen.getByRole("link", { name: "Excerpts" }));
  const buttons = await screen.findAllByRole("button", {
    name: "Go to passage",
  });
  fireEvent.click(buttons[0]);
  await screen.findByText("Could not reopen the excerpt.");
  expect(recorded).toEqual([]);

  seen.length = 0;
  holdPath = "/text/three.xhtml";
  const retryButtons = await screen.findAllByRole("button", {
    name: "Go to passage",
  });
  fireEvent.click(retryButtons[1]);
  await screen.findByText("Loading…");
  await waitFor(() => expect(releaseHeld).not.toBeNull());
  const release = releaseHeld;
  if (!release) throw new Error("Expected held document request");
  await act(async () => {
    appRouter.history.back();
  });
  await screen.findByRole("heading", { name: "Excerpts" });
  expect(seen).toContainEqual(
    expect.objectContaining({
      source: "excerpt",
      outcome: "cancel",
    }),
  );
  await act(async () => {
    release();
  });
  expect(recorded).toEqual([]);
});

test("carries temporary viewing departure separately from protected resume", async () => {
  stubExcerptGeometry();
  const recorded: TestHistory = [];
  installFetch("scroll", recorded, {
    position: Promise.resolve(
      Response.json({
        href: "text/three.xhtml",
        locations: {
          progression: 1,
          cssSelector: '[data-tomeshelf-block="1"]',
          characterOffset: 0,
        },
      }),
    ),
    excerpts: [
      {
        id: 1,
        href: "text/two.xhtml",
        text: "Two",
        range: {
          start: { block: 1, offset: 9 },
          end: { block: 1, offset: 12 },
        },
      },
    ],
  });

  // Opening an earlier document enters temporary navigation without writing history.
  window.history.replaceState(null, "", read(1));
  mountApp();
  await screen.findByText("Document One");
  await screen.findByText("Temporary navigation");

  fireEvent.click(screen.getByRole("link", { name: "Excerpts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Go to passage" }));
  await screen.findByText("Temporary navigation");

  await waitFor(() => {
    expect(recorded).toEqual([
      { href: "one", progression: 1, source: "jump-departure" },
      { href: "two", progression: 1, source: "jump-arrival" },
    ]);
  });

  fireEvent.click(
    screen.getByRole("button", { name: "Return to reading position" }),
  );
  await screen.findByText("Document Three");
  expect(window.location.pathname).toBe(read(3));
});

function order(name: "Previous" | "Next", role: "link" | "button" = "link") {
  return within(
    screen.getByRole("navigation", { name: "Reading order" }),
  ).getByRole(role, { name });
}

function complete(
  source: NavigationReport["source"],
  path: string,
  opts: {
    direction?: "next" | "previous";
    fragment?: string | null;
    at?: "start" | "end" | "spread";
    spreadStart?: number;
  } = {},
): NavigationReport {
  const report: NavigationReport = {
    outcome: "complete",
    source,
    destination: {
      path,
      fragment: opts.fragment ?? null,
      at: opts.at ?? "start",
      ...(opts.spreadStart === undefined
        ? {}
        : { spreadStart: opts.spreadStart }),
    },
  };
  if (opts.direction) report.direction = opts.direction;
  return report;
}

test("a direct open, a restore and a re-layout emit no navigation completion", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  window.dispatchEvent(new Event("resize"));
  expect(seen).toEqual([]);

  closeMounted?.();
  closeMounted = null;
  stashPendingRestore({
    bookId: book,
    error: false,
    locator: { href: "text/one.xhtml", locations: { progression: 0 } },
  });
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  expect(seen).toEqual([]);
});

test("scroll turns, contents and in-book links name their source", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();

  fireEvent.click(order("Next"));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen).toEqual([complete("turn", read(2), { direction: "next" })]);

  fireEvent.click(order("Previous"));
  expect(await screen.findByText("Document One")).toBeVisible();
  expect(seen[1]).toEqual(complete("turn", read(1), { direction: "previous" }));

  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  fireEvent.click(screen.getByRole("link", { name: "Two" }));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen[2]).toEqual(
    complete("contents", read(2), { fragment: "second-target" }),
  );
});

test("an in-book link completes at its fragment, including one in the same document", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "To two" }));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen).toEqual([
    complete("link", read(2), { fragment: "second-target" }),
  ]);

  closeMounted?.();
  closeMounted = null;
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Jump local" }));
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("link", read(1), { fragment: "local-target" }),
    ),
  );
  fireEvent.click(screen.getByRole("link", { name: "Jump other" }));
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("link", read(1), { fragment: "other-target" }),
    ),
  );
  await new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    window.history.back();
  });
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("traversal", read(1), { fragment: "local-target" }),
    ),
  );
  expect(takeNavigationIntent()).toBe("address");
});

test("a hash event alone cannot complete an unplaced fragment", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  setNavigationIntent("move", "#local-target", { source: "link", force: true });
  History.prototype.replaceState.call(
    window.history,
    window.history.state,
    "",
    `${read(1)}#local-target`,
  );
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(seen).toEqual([]);
});

test("a missing fragment restores the departure, and the next move still completes", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "To missing" }));
  await waitFor(() => expect(seen).toHaveLength(1));
  await waitFor(() => expect(window.location.pathname).toBe(read(1)));
  expect(await screen.findByText("Document One")).toBeVisible();
  expect(seen).toEqual([
    {
      outcome: "cancel",
      reason: "missing-fragment",
      source: "link",
      destination: {
        path: read(2),
        fragment: "missing",
        at: "start",
      },
    },
  ]);
  fireEvent.click(order("Next"));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen[1]).toEqual(complete("turn", read(2), { direction: "next" }));
});

test("a failed load restores the departure, including on a cached failure", async () => {
  failedDocuments.add("/text/two.xhtml");
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  for (let count = 1; count <= 2; count++) {
    fireEvent.click(order("Next"));
    await waitFor(() => expect(seen).toHaveLength(count));
    await waitFor(() => expect(window.location.pathname).toBe(read(1)));
    expect(await screen.findByText("Document One")).toBeVisible();
    expect(seen.at(-1)).toEqual({
      outcome: "cancel",
      reason: "failed-load",
      source: "turn",
      direction: "next",
      destination: { path: read(2), fragment: null, at: "start" },
    });
  }
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  fireEvent.click(screen.getByRole("link", { name: "Three" }));
  expect(await screen.findByText("Document Three")).toBeVisible();
  expect(seen[2]).toEqual(complete("contents", read(3)));
});

test("a newer jump wins over an already scheduled recovery", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  stops.push(
    subscribeNavigationReports((report) => {
      if (report.outcome !== "cancel") return;
      queueMicrotask(() => {
        fireEvent.click(screen.getByRole("button", { name: "Contents" }));
        fireEvent.click(screen.getByRole("link", { name: "Three" }));
      });
    }),
  );
  fireEvent.click(screen.getByRole("link", { name: "To missing" }));
  expect(await screen.findByText("Document Three")).toBeVisible();
  expect(window.location.pathname).toBe(read(3));
  expect(seen.map((report) => report.outcome)).toEqual(["cancel", "complete"]);
});

test("a failed manifest cancels the move that opened the book", async () => {
  failManifest = true;
  const seen = reports();
  window.history.replaceState(null, "", read(1));
  setNavigationIntent("move", read(1), { source: "contents", force: true });
  open("scroll");
  expect(
    await screen.findByText("This book could not be loaded. Please try again."),
  ).toBeVisible();
  await waitFor(() =>
    expect(seen).toEqual([
      {
        outcome: "cancel",
        reason: "failed-load",
        source: "contents",
        destination: { path: read(1), fragment: null, at: "start" },
      },
    ]),
  );
});

test("a hash change ignores reader chrome and a document that is not rendered yet", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Jump chrome" }));
  await waitFor(() =>
    expect(seen).toEqual([
      {
        outcome: "cancel",
        reason: "missing-fragment",
        source: "link",
        destination: {
          path: read(1),
          fragment: "tomeshelf-content",
          at: "start",
        },
      },
    ]),
  );

  seen.length = 0;
  setNavigationIntent("move", `${read(2)}#shared`, {
    source: "link",
    force: true,
  });
  History.prototype.replaceState.call(
    window.history,
    window.history.state,
    "",
    `${read(2)}#shared`,
  );
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(seen).toEqual([]);
  // Drop the probe and restore the address the reader is actually showing.
  setNavigationIntent("move", window.location.href);
  seen.length = 0;
  History.prototype.replaceState.call(
    window.history,
    window.history.state,
    "",
    read(1),
  );

  holdPath = "/text/two.xhtml";
  fireEvent.click(screen.getByRole("link", { name: "To shared" }));
  expect(seen).toEqual([]);
  releaseHeld?.();
  releaseHeld = null;
  holdPath = null;
  expect(await screen.findByText("Shared in two")).toBeVisible();
  expect(seen).toEqual([complete("link", read(2), { fragment: "shared" })]);
});

test("a modified scroll click does not arm a turn, so Back stays a traversal", async () => {
  const seen = reports();
  open("scroll");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(order("Next"));
  expect(await screen.findByText("Document Two")).toBeVisible();
  fireEvent.click(order("Previous"));
  expect(await screen.findByText("Document One")).toBeVisible();
  const before = seen.length;
  fireEvent.click(order("Next"), { ctrlKey: true });
  expect(window.location.pathname).toBe(read(1));
  await new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    window.history.back();
  });
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(complete("traversal", read(2))),
  );
  expect(seen.slice(before).some((report) => report.source === "turn")).toBe(
    false,
  );
});

test("a pages turn inside a document reports both directions and the spread it showed", async () => {
  spreadColumns.count = 3;
  const seen = reports();
  open("pages");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(order("Next", "button"));
  await waitFor(() =>
    expect(seen).toEqual([
      complete("turn", read(1), {
        direction: "next",
        at: "spread",
        spreadStart: 20,
      }),
    ]),
  );
  // Previous stays disabled until a scroll event refreshes the edges.
  // jsdom does not emit one for the spread move, so this turn uses the
  // key the reader handles.
  fireEvent.keyDown(document, { key: "ArrowLeft" });
  await waitFor(() =>
    expect(seen[1]).toEqual(
      complete("turn", read(1), { direction: "previous", spreadStart: 0 }),
    ),
  );
  expect(screen.getByText("Document One")).toBeVisible();
  expect(window.location.pathname).toBe(read(1));
  await waitFor(() => {
    const puts = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          url === `/api/books/${book}/position` &&
          (init as RequestInit | undefined)?.method === "PUT",
      );
    expect(puts.length).toBeGreaterThan(0);
  });
});

test("a failed backward pages turn does not place the next contents jump at the end", async () => {
  failedDocuments.add("/text/one.xhtml");
  const seen = reports();
  open("pages", 2);
  expect(await screen.findByText("Document Two")).toBeVisible();
  fireEvent.click(order("Previous", "button"));
  await waitFor(() => expect(seen).toHaveLength(1));
  await waitFor(() => expect(window.location.pathname).toBe(read(2)));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen).toEqual([
    {
      outcome: "cancel",
      reason: "failed-load",
      source: "turn",
      direction: "previous",
      destination: { path: read(1), fragment: null, at: "end" },
    },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  fireEvent.click(screen.getByRole("link", { name: "Three" }));
  expect(await screen.findByText("Document Three")).toBeVisible();
  expect(seen[1]).toEqual(complete("contents", read(3)));
});

test("pages turns complete at the next document's start and the previous document's end", async () => {
  const seen = reports();
  open("pages");
  expect(await screen.findByText("Document One")).toBeVisible();
  fireEvent.click(order("Next", "button"));
  expect(await screen.findByText("Document Two")).toBeVisible();
  expect(seen).toEqual([complete("turn", read(2), { direction: "next" })]);
  fireEvent.click(order("Previous", "button"));
  expect(await screen.findByText("Document One")).toBeVisible();
  expect(seen[1]).toEqual(
    complete("turn", read(1), { direction: "previous", at: "end" }),
  );
});

test.each(["cancel", "invalid offset", "stale identity", "navigation"])(
  "extension Locate releases its acknowledgement after %s",
  async (outcome) => {
    open("scroll");
    await screen.findByText("Document One");
    const liveArticle = () => {
      const live = document.getElementById("tomeshelf-content");
      if (!live) throw new Error("Expected a reading article");
      return live;
    };
    let article = liveArticle();
    const send = (action: string, detail: object) =>
      fireEvent(
        article,
        new CustomEvent(`tomeshelf:locate-${action}`, { detail }),
      );
    const ack = vi.fn();
    const receive = (event: Event) => ack((event as CustomEvent).detail);
    article.addEventListener("tomeshelf:locate-ack", receive);
    const begin = (requestId: string) =>
      send("begin", {
        requestId,
        render: Number(article.dataset.tomeshelfRender),
      });

    await waitFor(() => {
      expect(article.dataset.tomeshelfLocate).toBe("1");
      begin("first");
      expect(ack).toHaveBeenCalledTimes(1);
    });
    const first = ack.mock.calls[0][0];
    expect(first).toMatchObject({
      requestId: "first",
      bookId: book,
      document: 1,
    });
    begin("busy");
    expect(ack).toHaveBeenCalledTimes(1);

    if (outcome === "cancel") send("cancel", first);
    if (outcome === "invalid offset")
      send("complete", { ...first, block: 1, offset: 12 });
    if (outcome === "stale identity") {
      send("cancel", { ...first, document: 2 });
      send("complete", { ...first, render: -1, block: 1, offset: 0 });
      begin("still busy");
      expect(ack).toHaveBeenCalledTimes(1);
      send("cancel", first);
    }
    if (outcome === "navigation") {
      fireEvent.click(order("Next"));
      await screen.findByText("Document Two");
      article = liveArticle();
      article.addEventListener("tomeshelf:locate-ack", receive);
      expect(Number(article.dataset.tomeshelfRender)).not.toBe(first.render);
      send("complete", { ...first, block: 1, offset: 0 });
    }

    await waitFor(() => {
      begin("second");
      expect(ack).toHaveBeenCalledTimes(2);
    });
    expect(ack.mock.calls[1][0].token).not.toBe(first.token);
    expect(screen.queryByText("Temporary navigation")).not.toBeInTheDocument();
  },
);

async function openHistoryPage() {
  await act(() => appRouter.navigate({ href: `/books/${book}/history` }));
  await screen.findByRole("heading", { name: "Location history" });
}

function openHistorySettings() {
  fireEvent.click(screen.getByText("History settings"));
}

async function chooseHistory(name: RegExp) {
  await openHistoryPage();
  fireEvent.click(await screen.findByRole("button", { name }));
}

async function openBookmarks() {
  fireEvent.click(await screen.findByRole("button", { name: "Bookmarks" }));
  return within(screen.getByRole("dialog", { name: "Bookmarks" }));
}

test("an older server leaves reading and history usable without bookmark controls or requests", async () => {
  open("scroll", 1, [{ href: "one", progression: 0 }]);
  await screen.findByText("Document One");
  expect(screen.queryByRole("button", { name: "Location history" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Location history" })).toBeNull();
  await openHistoryPage();
  await screen.findByRole("button", { name: /^One\b/ });
  expect(screen.queryByRole("button", { name: "Save bookmark" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Bookmarks" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Save this location" }),
  ).toBeNull();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url).includes("/bookmarks")),
  ).toBe(false);
});

test("saving captures the live view and retries the same bookmark after a failure", async () => {
  const post = vi
    .fn<(payload: object) => Response>()
    .mockReturnValueOnce(new Response(null, { status: 500 }))
    .mockReturnValueOnce(Response.json({ id: 1, locator: {} }));
  bookmarkAPI = (_url, init) =>
    init?.method === "POST"
      ? post(JSON.parse(String(init.body)))
      : Response.json([]);
  open("scroll");
  await screen.findByText("Document One");
  const dialog = await openBookmarks();
  await dialog.findByText("No bookmarks yet.");
  screen.getByRole("article").getBoundingClientRect = () =>
    new DOMRect(0, -200, 400, window.innerHeight + 400);
  fireEvent.click(dialog.getByRole("button", { name: "Save this location" }));
  await dialog.findByText("Could not save bookmark.");
  fireEvent.click(dialog.getByRole("button", { name: "Retry save" }));
  await dialog.findByText("Bookmark saved.");
  expect(post.mock.calls[0][0]).toMatchObject({
    expectedAccount: "reader",
    requestId: expect.any(String),
    locator: { href: "text/one.xhtml", locations: { progression: 0.5 } },
  });
  expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
  expect(screen.queryByText("Temporary navigation")).toBeNull();
});

test.each(["account", "book"])(
  "a late bookmark list stays in its original %s scope",
  async (changed) => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const list = vi.fn((url: string) =>
      url === "/api/books/book/bookmarks?expectedAccount=reader"
        ? held
        : Response.json([]),
    );
    bookmarkAPI = list;
    open("scroll", 1, []);
    await screen.findByText("Document One");
    await openBookmarks();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    await changeCollectionScope(changed, "bookmarks");
    const dialog = await openBookmarks();
    await dialog.findByText("No bookmarks yet.");
    await act(() =>
      release(
        Response.json([
          {
            id: 1,
            locator: { href: "text/two.xhtml", locations: { progression: 0 } },
          },
        ]),
      ),
    );
    expect(dialog.queryByRole("button", { name: /Two/ })).toBeNull();
    expect(dialog.getByText("No bookmarks yet.")).toBeVisible();
  },
);

async function openSavedLocation(
  source: "history" | "bookmark",
  href: "one" | "two",
) {
  const name = href === "one" ? /One/ : /Two/;
  if (source === "bookmark") {
    bookmarkAPI = () =>
      Response.json([
        {
          id: 1,
          locator: {
            href: `text/${href}.xhtml`,
            locations: { progression: 0 },
          },
        },
      ]);
  }
  if (source === "history") {
    positionResponse = () =>
      Response.json({ href: "text/one.xhtml", locations: { progression: 0 } });
  }
  open(
    "scroll",
    1,
    source === "history" ? [{ href, progression: 0 }] : undefined,
  );
  await screen.findByText("Document One");
  if (source === "history") await chooseHistory(name);
  else {
    const dialog = await openBookmarks();
    fireEvent.click(await dialog.findByRole("button", { name }));
  }
}

test.each(["history", "bookmark"] as const)(
  "selecting the current %s location enters temporary navigation without a save",
  async (source) => {
    await openSavedLocation(source, "one");
    await screen.findByText("Temporary navigation");
    expect(window.location.pathname).toBe(read(1));
    expect(
      vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method),
    ).toEqual([]);
  },
);

test.each([
  ["history", "failed"],
  ["history", "superseded"],
  ["history", "account-changed"],
  ["bookmark", "failed"],
  ["bookmark", "account-changed"],
] as const)(
  "a %s placement that is %s keeps the departure until another move succeeds",
  async (source, outcome) => {
    if (outcome === "failed") failedDocuments.add("/text/two.xhtml");
    else holdPath = "/text/two.xhtml";
    const log = reports();
    await openSavedLocation(source, "two");
    if (outcome === "superseded") {
      await waitFor(() => expect(releaseHeld).not.toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "Contents" }));
      fireEvent.click(screen.getByRole("link", { name: /^Three$/ }));
      releaseHeld?.();
      await screen.findByText("Document Three");
    } else {
      if (outcome === "account-changed") {
        await waitFor(() => expect(releaseHeld).not.toBeNull());
        historyOwner = "other";
        fireEvent(window, new Event("visibilitychange"));
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "other" })).toBeVisible(),
        );
        releaseHeld?.();
      } else {
        await screen.findByText("Could not open that location.");
      }
      if (source === "history") {
        await waitFor(() =>
          expect(window.location.pathname).toBe(`/books/${book}/history`),
        );
      } else {
        await waitFor(() => expect(window.location.pathname).toBe(read(1)));
        await screen.findByText("Document One");
        expect(screen.queryByText("Temporary navigation")).toBeNull();
      }
      expect(
        vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method),
      ).toEqual([]);
    }
    expect(log).toContainEqual(
      expect.objectContaining({
        source,
        outcome: "cancel",
        reason: outcome === "failed" ? "failed-load" : outcome,
      }),
    );
  },
);

test("restoring a standalone history row preserves recorded moves", async () => {
  const entries: TestHistory = [];
  open("scroll", 1, entries);
  await screen.findByText("Document One");
  fireEvent.click(order("Next"));
  await screen.findByText("Document Two");
  fireEvent.click(order("Next"));
  await screen.findByText("Document Three");
  await waitFor(() => expect(entries).toHaveLength(2));
  const recorded = entries.slice();
  await chooseHistory(/^Two\b/);
  await screen.findByText("Document Two");
  expect(entries).toEqual(recorded);
  await act(() => appRouter.history.back());
  await screen.findByRole("button", { name: /^Three\b/ });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(entries).toEqual(recorded);
});

test("the location history page hides the empty state after a failed refresh", async () => {
  open("scroll", 1, []);
  await openHistoryPage();
  await screen.findByText("No locations yet.");
  await act(() => appRouter.history.back());
  await screen.findByText("Document One");

  failHistory = true;
  await openHistoryPage();
  await screen.findByText("Could not load location history.");
  expect(screen.queryByText("No locations yet.")).not.toBeInTheDocument();
});

test("location history without retention account evidence cannot be edited", async () => {
  retentionEvidence = false;
  open("scroll", 1, [{ href: "two", progression: 0 }]);
  await screen.findByText("Document One");
  await openHistoryPage();
  openHistorySettings();
  await screen.findByText("Could not load the history limit.");
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Two/ })).toBeEnabled();
});

test("a saved history limit validates input, handles errors, and refreshes rows", async () => {
  open("scroll", 1, [{ href: "two", progression: 0 }]);
  await screen.findByText("Document One");
  await openHistoryPage();
  const settings = screen.getByText("History settings");
  expect(settings.closest("details")).not.toHaveAttribute("open");
  openHistorySettings();
  expect(settings.closest("details")).toHaveAttribute("open");
  const input = await screen.findByRole("spinbutton", {
    name: "History limit",
  });
  const save = screen.getByRole("button", { name: "Save limit" });
  for (const invalid of ["", "0", "1.5", "1001", "100"]) {
    fireEvent.change(input, { target: { value: invalid } });
    expect(save).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "1" } });
  fireEvent.click(save);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(fetch).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ method: "PUT" }),
  );

  retentionSave = () => new Response(null, { status: 500 });
  const confirm = () => {
    fireEvent.click(save);
    fireEvent.click(screen.getByRole("button", { name: "Confirm save" }));
  };
  confirm();
  await screen.findByText("Could not save the history limit.");
  expect(fetch).toHaveBeenCalledWith(
    `/api/books/${book}/history/retention`,
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ limit: 1, expectedAccount: "reader" }),
    }),
  );
  expect(screen.getByRole("button", { name: /Two/ })).toBeEnabled();

  retentionSave = () => {
    failHistory = true;
    return new Response(null, { status: 204 });
  };
  confirm();
  await screen.findByText(
    "History limit saved. Could not refresh location history.",
  );
  expect(input).toHaveValue(1);
  expect(screen.queryByRole("button", { name: /Two/ })).not.toBeInTheDocument();
  failHistory = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Retry history refresh" }),
  );
  await screen.findByRole("button", { name: /Two/ });
});

test.each(["account", "book"])(
  "a late retention save stays in its original %s",
  async (changed) => {
    let release!: (response: Response) => void;
    retentionSave = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    open("scroll", 1, []);
    await openHistoryPage();
    openHistorySettings();
    fireEvent.change(
      await screen.findByRole("spinbutton", { name: "History limit" }),
      {
        target: { value: "1" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm save" }));
    await screen.findByText("Saving history limit…");
    await changeCollectionScope(changed, "history");
    openHistorySettings();
    expect(
      await screen.findByRole("spinbutton", { name: "History limit" }),
    ).toHaveValue(42);
    await act(async () => release(new Response(null, { status: 204 })));
    expect(
      screen.getByRole("spinbutton", { name: "History limit" }),
    ).toHaveValue(42);
    expect(screen.queryByText("History limit saved.")).not.toBeInTheDocument();
  },
);

async function changeCollectionScope(
  changed: string,
  collection: "history" | "bookmarks",
) {
  if (changed === "account") {
    historyOwner = "other";
    fireEvent(window, new Event("visibilitychange"));
    await screen.findByRole("button", { name: /^other$/ });
  } else {
    const dest =
      collection === "history"
        ? "/books/other-book/history"
        : read(1).replace("/book/", "/other-book/");
    await act(() => appRouter.navigate({ href: dest }));
  }
  if (collection === "bookmarks") return;
  const next =
    changed === "account"
      ? `${book}/history?expectedAccount=other`
      : "other-book/history?expectedAccount=reader";
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(`/api/books/${next}`, expect.anything()),
  );
}

test.each(["account", "book"])(
  "late list and retention responses stay in their original %s",
  async (scope) => {
    let release!: () => void;
    waitForHistory = new Promise((resolve) => {
      release = resolve;
    });
    open("scroll", 1, [{ href: "two", progression: 0 }]);
    await screen.findByText("Document One");
    await openHistoryPage();
    openHistorySettings();
    await screen.findByText("Loading location history…");
    await screen.findByText("Loading history limit…");
    await changeCollectionScope(scope, "history");
    openHistorySettings();
    await act(async () => release());
    await screen.findByText("No locations yet.");
    expect(
      await screen.findByRole("spinbutton", { name: "History limit" }),
    ).toHaveValue(42);
  },
);

test("direct entry on the history page waits for resume lookup before placing a row", async () => {
  let releasePosition!: (response: Response) => void;
  positionResponse = () =>
    new Promise<Response>((resolve) => {
      releasePosition = resolve;
    });
  window.history.replaceState(null, "", `/books/${book}/history`);
  installFetch("scroll", [
    { href: "one", progression: 0 },
    { href: "two", progression: 0 },
  ]);
  mountApp(true);
  fireEvent.click(await screen.findByRole("button", { name: /^Two\b/ }));
  await screen.findByText("Loading…");
  expect(screen.queryByText("Document Two")).toBeNull();
  expect(window.location.pathname).toBe(read(2));

  await act(() =>
    releasePosition(
      Response.json({ href: "text/one.xhtml", locations: { progression: 0 } }),
    ),
  );
  await screen.findByText("Document Two");
  await screen.findByText("Temporary navigation");
  expect(
    vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method),
  ).toEqual([]);
});

test("direct entry with confirmed absent resume starts ordinary reading", async () => {
  positionResponse = () => new Response(null, { status: 404 });
  window.history.replaceState(null, "", `/books/${book}/history`);
  installFetch("scroll", [
    { href: "one", progression: 0 },
    { href: "two", progression: 0 },
  ]);
  mountApp();
  fireEvent.click(await screen.findByRole("button", { name: /^Two\b/ }));
  await screen.findByText("Document Two");
  expect(screen.queryByText("Temporary navigation")).toBeNull();
  expect(
    vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method),
  ).toEqual([]);
});

async function expectForwardStaysOnHistory(row: RegExp) {
  await act(async () => {
    await new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
      appRouter.history.forward();
    });
  });
  await screen.findByRole("button", { name: row });
  expect(window.location.pathname).toBe(`/books/${book}/history`);
  expect(screen.queryByText("Document Two")).toBeNull();
}

test("direct entry with failed resume lookup returns to the history page with feedback", async () => {
  positionResponse = () => new Response(null, { status: 500 });
  window.history.replaceState(null, "", `/books/${book}/history`);
  installFetch("scroll", [{ href: "two", progression: 0 }]);
  mountApp();
  fireEvent.click(await screen.findByRole("button", { name: /^Two\b/ }));
  await waitFor(() =>
    expect(window.location.pathname).toBe(`/books/${book}/history`),
  );
  await screen.findByText("Could not open that location.");
  expect(window.history.state?.historyUnavailable).toBeFalsy();
  positionResponse = () => new Response(null, { status: 404 });
  await expectForwardStaysOnHistory(/^Two\b/);
  expect(
    vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method),
  ).toEqual([]);
});

test("a failed history row open returns to the original history entry so Forward stays on history and one Back restores the reader", async () => {
  open("scroll", 1, [{ href: "two", progression: 0 }]);
  await screen.findByText("Document One");
  await openHistoryPage();
  failedDocuments.add("/text/two.xhtml");
  fireEvent.click(await screen.findByRole("button", { name: /^Two\b/ }));
  await screen.findByText("Could not open that location.");
  expect(window.history.state?.historyUnavailable).toBeFalsy();
  expect(window.location.pathname).toBe(`/books/${book}/history`);
  failedDocuments.delete("/text/two.xhtml");
  await expectForwardStaysOnHistory(/^Two\b/);
  await act(() => appRouter.history.back());
  await waitFor(() => expect(window.location.pathname).toBe(read(1)));
  await screen.findByText("Document One");
});

test("returning from Location history preserves later same-document fragment navigation and traversal", async () => {
  const seen = reports();
  open("scroll", 1, []);
  await screen.findByText("Document One");
  await openHistoryPage();
  await act(() => appRouter.history.back());
  await screen.findByText("Document One");
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(complete("traversal", read(1))),
  );
  fireEvent.click(screen.getByRole("link", { name: "Jump local" }));
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("link", read(1), { fragment: "local-target" }),
    ),
  );
  fireEvent.click(screen.getByRole("link", { name: "Jump other" }));
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("link", read(1), { fragment: "other-target" }),
    ),
  );
  await new Promise<void>((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    window.history.back();
  });
  await waitFor(() =>
    expect(seen.at(-1)).toEqual(
      complete("traversal", read(1), { fragment: "local-target" }),
    ),
  );
});

test("direct entry on the history page shows a manifest failure with retry and unlocks rows on recovery", async () => {
  failManifest = true;
  window.history.replaceState(null, "", `/books/${book}/history`);
  installFetch("scroll", [{ href: "two", progression: 0 }]);
  mountApp();
  await screen.findByText("Could not load book details.");
  expect(
    screen.getByRole("button", { name: /^Unavailable document\b/ }),
  ).toBeDisabled();

  failManifest = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry book details" }));
  const row = await screen.findByRole("button", { name: /^Two\b/ });
  expect(row).toBeEnabled();
  expect(
    screen.queryByText("Could not load book details."),
  ).not.toBeInTheDocument();
});
