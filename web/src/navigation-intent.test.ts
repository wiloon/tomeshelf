import { afterEach, expect, test } from "vitest";
import {
  cancelNavigationLoad,
  finishNavigationArrival,
  type NavigationReport,
  pendingNavigationToken,
  retainPendingTraversal,
  setNavigationIntent,
  subscribeNavigationReports,
  takeNavigationIntent,
} from "./navigation-intent";

const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops) stop();
  stops.length = 0;
  window.history.replaceState(null, "", "/");
  // Drop a completion the test left pending without treating it as an arrival.
  setNavigationIntent("move", window.location.href);
  takeNavigationIntent();
});

function reports(): { list: NavigationReport[]; stop: () => void } {
  const list: NavigationReport[] = [];
  const stop = subscribeNavigationReports((report) => list.push(report));
  stops.push(stop);
  return { list, stop };
}

// jsdom traverses history on a later task, after the URL has changed.
function goBack(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
    window.history.back();
  });
}

const start = {
  path: "/books/1/read/2",
  fragment: null,
  fragmentFound: false,
  placed: "start" as const,
};

test("a cross-document link with a fragment is still a move when the hash has not landed yet", () => {
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2#second-target");
  window.history.replaceState(null, "", "/books/1/read/2");
  expect(takeNavigationIntent()).toBe("move");
});

test("force keeps a move when the router has already updated the address", () => {
  window.history.replaceState(null, "", "/books/1/read/2#second-target");
  setNavigationIntent("move", "/books/1/read/2#second-target", {
    force: true,
  });
  expect(takeNavigationIntent()).toBe("move");
});

test("a placement on another document leaves the move mark for later", () => {
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2");
  expect(takeNavigationIntent()).toBe("address");
  window.history.replaceState(null, "", "/books/1/read/2");
  expect(takeNavigationIntent()).toBe("move");
});

test("a placement on a third document still leaves the mark until the target", () => {
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2");
  window.history.replaceState(null, "", "/books/1/read/3");
  expect(takeNavigationIntent()).toBe("address");
  window.history.replaceState(null, "", "/books/1/read/2");
  expect(takeNavigationIntent()).toBe("move");
});

test("a turn completes once at the addressed start and keeps its direction", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2", {
    source: "turn",
    direction: "next",
  });
  const token = pendingNavigationToken("/books/1/read/2");
  expect(token).not.toBeNull();
  // Placement on the addressed document still sees a move, and taking it
  // does not settle the completion.
  window.history.replaceState(null, "", "/books/1/read/2");
  expect(takeNavigationIntent()).toBe("move");
  finishNavigationArrival(token ?? -1, start);
  finishNavigationArrival(token ?? -1, start);
  expect(seen.list).toEqual([
    {
      outcome: "complete",
      source: "turn",
      direction: "next",
      destination: { path: "/books/1/read/2", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("a backward pages turn completes only at the expected end", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/2");
  setNavigationIntent("move", "/books/1/read/1", {
    source: "turn",
    direction: "previous",
    at: "end",
  });
  const token = pendingNavigationToken("/books/1/read/1") ?? -1;
  finishNavigationArrival(token, {
    path: "/books/1/read/1",
    fragment: null,
    fragmentFound: false,
    placed: "start",
  });
  expect(seen.list).toEqual([]);
  finishNavigationArrival(token, {
    path: "/books/1/read/1",
    fragment: null,
    fragmentFound: false,
    placed: "end",
  });
  expect(seen.list).toEqual([
    {
      outcome: "complete",
      source: "turn",
      direction: "previous",
      destination: { path: "/books/1/read/1", fragment: null, at: "end" },
    },
  ]);
  seen.stop();
});

test("contents and in-book links name their source and fragment", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2#second-target", {
    source: "contents",
  });
  const contents = pendingNavigationToken("/books/1/read/2") ?? -1;
  // The hash has not landed: leave the intent for the real placement.
  finishNavigationArrival(contents, start);
  expect(seen.list).toEqual([]);
  finishNavigationArrival(contents, {
    path: "/books/1/read/2",
    fragment: "second-target",
    fragmentFound: true,
    placed: "fragment",
  });
  window.history.replaceState(null, "", "/books/1/read/2#second-target");
  setNavigationIntent("move", "#local-target", { source: "link", force: true });
  const link = pendingNavigationToken("/books/1/read/2") ?? -1;
  finishNavigationArrival(link, {
    path: "/books/1/read/2",
    fragment: "local-target",
    fragmentFound: true,
    placed: "fragment",
  });
  expect(seen.list).toEqual([
    {
      outcome: "complete",
      source: "contents",
      destination: {
        path: "/books/1/read/2",
        fragment: "second-target",
        at: "start",
      },
    },
    {
      outcome: "complete",
      source: "link",
      destination: {
        path: "/books/1/read/2",
        fragment: "local-target",
        at: "start",
      },
    },
  ]);
  seen.stop();
});

test("a missing fragment cancels, and the next move can still complete", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2#missing", {
    source: "link",
    force: true,
  });
  const missing = pendingNavigationToken("/books/1/read/2") ?? -1;
  finishNavigationArrival(missing, {
    path: "/books/1/read/2",
    fragment: "missing",
    fragmentFound: false,
    placed: "start",
  });
  setNavigationIntent("move", "/books/1/read/3", {
    source: "turn",
    direction: "next",
  });
  finishNavigationArrival(pendingNavigationToken("/books/1/read/3") ?? -1, {
    ...start,
    path: "/books/1/read/3",
  });
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "missing-fragment",
      source: "link",
      destination: {
        path: "/books/1/read/2",
        fragment: "missing",
        at: "start",
      },
    },
    {
      outcome: "complete",
      source: "turn",
      direction: "next",
      destination: { path: "/books/1/read/3", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("a failed load cancels only that document, then the next move completes", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2", {
    source: "turn",
    direction: "next",
  });
  cancelNavigationLoad("/books/1/read/1");
  expect(seen.list).toEqual([]);
  cancelNavigationLoad("/books/1/read/2");
  finishNavigationArrival(1, start);
  setNavigationIntent("move", "/books/1/read/3", {
    source: "contents",
  });
  finishNavigationArrival(pendingNavigationToken("/books/1/read/3") ?? -1, {
    ...start,
    path: "/books/1/read/3",
  });
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "failed-load",
      source: "turn",
      direction: "next",
      destination: { path: "/books/1/read/2", fragment: null, at: "start" },
    },
    {
      outcome: "complete",
      source: "contents",
      destination: { path: "/books/1/read/3", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("a superseded move is cancelled and a stale arrival cannot consume the next one", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2#one", {
    source: "link",
    force: true,
  });
  const stale = pendingNavigationToken("/books/1/read/2") ?? -1;
  setNavigationIntent("move", "/books/1/read/2#two", { source: "contents" });
  const next = pendingNavigationToken("/books/1/read/2") ?? -1;
  finishNavigationArrival(stale, {
    path: "/books/1/read/2",
    fragment: "one",
    fragmentFound: true,
    placed: "fragment",
  });
  // A placement aimed at the old fragment must not settle the new intent.
  finishNavigationArrival(next, {
    path: "/books/1/read/2",
    fragment: "one",
    fragmentFound: true,
    placed: "fragment",
  });
  finishNavigationArrival(next, {
    path: "/books/1/read/3",
    fragment: "two",
    fragmentFound: true,
    placed: "fragment",
  });
  finishNavigationArrival(next, {
    path: "/books/1/read/2",
    fragment: "two",
    fragmentFound: true,
    placed: "fragment",
  });
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "superseded",
      source: "link",
      destination: { path: "/books/1/read/2", fragment: "one", at: "start" },
    },
    {
      outcome: "complete",
      source: "contents",
      destination: { path: "/books/1/read/2", fragment: "two", at: "start" },
    },
  ]);
  seen.stop();
});

test("browser traversal is not a direct address, including a fragment-only one", async () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  expect(pendingNavigationToken("/books/1/read/1")).toBeNull();
  finishNavigationArrival(1, {
    ...start,
    path: "/books/1/read/1",
  });
  expect(seen.list).toEqual([]);
  expect(takeNavigationIntent()).toBe("address");

  window.history.pushState(null, "", "/books/1/read/1#local");
  window.history.pushState(null, "", "/books/1/read/1#other");
  await goBack();
  const token = pendingNavigationToken("/books/1/read/1") ?? -1;
  expect(takeNavigationIntent()).toBe("address");
  finishNavigationArrival(token, {
    path: "/books/1/read/1",
    fragment: "local",
    fragmentFound: true,
    placed: "fragment",
  });
  expect(seen.list).toEqual([
    {
      outcome: "complete",
      source: "traversal",
      destination: { path: "/books/1/read/1", fragment: "local", at: "start" },
    },
  ]);
  seen.stop();
});

test("back is a traversal even when it lands on a pending turn", async () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/2");
  window.history.pushState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2", {
    source: "turn",
    direction: "next",
  });
  await goBack();
  expect(seen.list[0]).toEqual({
    outcome: "cancel",
    reason: "superseded",
    source: "turn",
    direction: "next",
    destination: { path: "/books/1/read/2", fragment: null, at: "start" },
  });
  const token = pendingNavigationToken("/books/1/read/2") ?? -1;
  finishNavigationArrival(token, {
    path: "/books/1/read/2",
    fragment: null,
    fragmentFound: false,
    placed: "start",
  });
  expect(seen.list[1]).toEqual({
    outcome: "complete",
    source: "traversal",
    destination: { path: "/books/1/read/2", fragment: null, at: "start" },
  });
  seen.stop();
});

test("a stale failure token does not cancel a newer intent", () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2", {
    source: "turn",
    direction: "next",
  });
  const stale = pendingNavigationToken("/books/1/read/2") ?? -1;
  setNavigationIntent("move", "/books/1/read/2", {
    source: "contents",
    force: true,
  });
  cancelNavigationLoad("/books/1/read/2", stale);
  finishNavigationArrival(pendingNavigationToken("/books/1/read/2") ?? -1, {
    path: "/books/1/read/2",
    fragment: null,
    fragmentFound: false,
    placed: "start",
  });
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "superseded",
      source: "turn",
      direction: "next",
      destination: { path: "/books/1/read/2", fragment: null, at: "start" },
    },
    {
      outcome: "complete",
      source: "contents",
      destination: { path: "/books/1/read/2", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("leaving the reader cancels an in-flight move instead of completing it", async () => {
  const seen = reports();
  window.history.replaceState(null, "", "/");
  window.history.pushState(null, "", "/books/1/read/1");
  setNavigationIntent("move", "/books/1/read/2", {
    source: "turn",
    direction: "next",
  });
  await goBack();
  expect(pendingNavigationToken("/books/1/read/2")).toBeNull();
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "superseded",
      source: "turn",
      direction: "next",
      destination: { path: "/books/1/read/2", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("a traversal to another document while a fragment click is armed supersedes the fragment intent", async () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  window.history.pushState(null, "", "/books/1/read/2");
  const token = setNavigationIntent("move", "/books/1/read/2#local", {
    force: true,
    source: "link",
  });
  expect(token).not.toBeNull();
  retainPendingTraversal(token ?? -1);

  await goBack();
  expect(pendingNavigationToken("/books/1/read/2")).toBeNull();
  const traversalToken = pendingNavigationToken("/books/1/read/1");
  expect(traversalToken).not.toBeNull();
  finishNavigationArrival(traversalToken ?? -1, {
    path: "/books/1/read/1",
    fragment: null,
    fragmentFound: false,
    placed: "start",
  });
  expect(seen.list).toEqual([
    {
      outcome: "cancel",
      reason: "superseded",
      source: "link",
      destination: { path: "/books/1/read/2", fragment: "local", at: "start" },
    },
    {
      outcome: "complete",
      source: "traversal",
      destination: { path: "/books/1/read/1", fragment: null, at: "start" },
    },
  ]);
  seen.stop();
});

test("a traversal back to an earlier fragment entry with the same address is not suppressed as a new click", async () => {
  const seen = reports();
  window.history.replaceState(null, "", "/books/1/read/1");
  const firstToken = setNavigationIntent("move", "/books/1/read/1#local", {
    force: true,
    source: "link",
  });
  expect(firstToken).not.toBeNull();
  retainPendingTraversal(firstToken ?? -1);
  // Simulate the first fragment click creating its history entry and firing popstate.
  window.history.pushState(null, "", "/books/1/read/1#local");
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  finishNavigationArrival(firstToken ?? -1, {
    path: "/books/1/read/1",
    fragment: "local",
    fragmentFound: true,
    placed: "fragment",
  });

  window.history.pushState(null, "", "/books/1/read/1#other");
  const secondToken = setNavigationIntent("move", "/books/1/read/1#local", {
    force: true,
    source: "link",
  });
  expect(secondToken).not.toBeNull();
  retainPendingTraversal(secondToken ?? -1);

  await goBack();
  const traversalToken = pendingNavigationToken("/books/1/read/1");
  expect(traversalToken).not.toBeNull();
  expect(traversalToken).not.toBe(secondToken);
  finishNavigationArrival(traversalToken ?? -1, {
    path: "/books/1/read/1",
    fragment: "local",
    fragmentFound: true,
    placed: "fragment",
  });
  expect(seen.list).toEqual([
    {
      outcome: "complete",
      source: "link",
      destination: { path: "/books/1/read/1", fragment: "local", at: "start" },
    },
    {
      outcome: "cancel",
      reason: "superseded",
      source: "link",
      destination: { path: "/books/1/read/1", fragment: "local", at: "start" },
    },
    {
      outcome: "complete",
      source: "traversal",
      destination: { path: "/books/1/read/1", fragment: "local", at: "start" },
    },
  ]);
  seen.stop();
});
