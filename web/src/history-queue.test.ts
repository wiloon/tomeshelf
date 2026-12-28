import { afterEach, expect, test, vi } from "vitest";
import { createHistoryQueue } from "./history-queue";

const supported = { username: "reader", privateHistory: true };
const point = (characterOffset: number) => ({
  href: "one.xhtml",
  locations: { progression: 0, cssSelector: "#p", characterOffset },
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("history retries the identical head twice before sending the next sequence", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  const queue = createHistoryQueue("this-tab");
  queue.identify(supported);
  const record = queue.writer("first");
  record?.(point(4), "click");
  queue.identify({ ...supported });
  queue.writer("first")?.(point(4), "scroll");
  record?.(point(9), "page-turn");
  queue.writer("second")?.(point(2), "scroll");
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/api/books/first/history",
    "/api/books/second/history",
  ]);
  await vi.runAllTimersAsync();
  const first = send.mock.calls
    .filter(([url]) => url === "/api/books/first/history")
    .map(([, init]) => init?.body as string);
  expect(first).toHaveLength(4);
  expect(first.slice(0, 3)).toEqual(Array(3).fill(first[0]));
  const [head, tail] = [first[0], first[3]].map((body) => JSON.parse(body));
  expect(head).toMatchObject({
    tabId: "this-tab",
    expectedAccount: "reader",
    source: "click",
    ...point(4),
  });
  expect(tail).toMatchObject({ ...point(9), tabId: "this-tab" });
  expect(tail.sequence).toBeGreaterThan(head.sequence);
});

test("history keeps another book's pending write when a book returns 404", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  const queue = createHistoryQueue("this-tab");
  queue.identify(supported);
  queue.writer("missing")?.(point(4), "click");
  const record = queue.writer("second");
  record?.(point(1), "page-turn");
  record?.(point(2), "page-turn");

  await vi.runAllTimersAsync();

  expect(send.mock.calls.map(([url]) => url)).toEqual([
    "/api/books/missing/history",
    "/api/books/second/history",
    "/api/books/second/history",
  ]);
  expect(JSON.parse(send.mock.calls[2][1]?.body as string)).toMatchObject({
    ...point(2),
    expectedAccount: "reader",
  });
});

test("history discards pending writes on a change of account, capability or authorization", async () => {
  vi.useFakeTimers();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  const queue = createHistoryQueue("this-tab");
  queue.identify({ username: "legacy" });
  queue.writer("first")?.(point(0), "scroll");
  expect(send).not.toHaveBeenCalled();
  queue.identify(supported);
  const old = queue.writer("first");
  old?.(point(4), "click");
  old?.(point(5), "click");
  await vi.advanceTimersByTimeAsync(0);
  queue.identify({ ...supported, username: "other" });
  old?.(point(8), "click");
  queue.writer("second")?.(point(1), "page-turn");
  queue.writer("second")?.(point(2), "page-turn");
  await vi.runAllTimersAsync();
  queue.identify({ ...supported, username: "other" });
  queue.writer("second")?.(point(3), "page-turn");
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[1][1]?.body as string)).toMatchObject({
    expectedAccount: "other",
    ...point(1),
  });
});
