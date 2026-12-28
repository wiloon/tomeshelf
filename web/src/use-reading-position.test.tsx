import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Locator } from "./position";
import { createSaveQueue } from "./save-queue";
import { useReadingPosition } from "./use-reading-position";

const fixtures = vi.hoisted(() => ({
  raw: null as string | null,
  user: "reader" as string | undefined,
  change: vi.fn(),
  depart: vi.fn(),
  capture: vi.fn(),
  apply: vi.fn(),
}));
const queue = {
  change: fixtures.change,
  depart: fixtures.depart,
  history: { writer: () => undefined },
};
vi.mock("./auth", () => ({
  useIdentity: () =>
    fixtures.user
      ? { isSuccess: true, data: { username: fixtures.user } }
      : { isSuccess: false },
}));
vi.mock("./position-queue", () => ({ usePositionQueue: () => queue }));
vi.mock("./position", () => ({
  captureLocator: fixtures.capture,
  applyLocator: fixtures.apply,
  precedesLocator: () => false,
}));
vi.mock("./position-recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./position-recovery")>()),
  takeReloadView: () => fixtures.raw,
}));

const resume: Locator = { href: "one", locations: { progression: 0.8 } };
const viewing: Locator = { href: "two", locations: { progression: 0.2 } };
const options = {
  bookId: "book",
  href: "two",
  layout: "scroll" as const,
  enabled: true,
  pagesRestore: () => null,
  loadSettled: true,
  durableResume: resume,
};

beforeEach(() => {
  vi.resetAllMocks();
  fixtures.raw = null;
  fixtures.user = "reader";
  window.history.replaceState(null, "", "/books/book/read/2");
  document.body.innerHTML = '<article id="tomeshelf-content"></article>';
  fixtures.capture.mockReturnValue(viewing);
  fixtures.apply.mockImplementation((_content, locator) => {
    fixtures.capture.mockReturnValue(locator);
    return "restored";
  });
});
afterEach(() => {
  document.body.innerHTML = "";
  sessionStorage.clear();
});

function stored(locator: Locator, extra = {}) {
  return JSON.stringify({
    user: "reader",
    address: window.location.href,
    locator,
    ...extra,
  });
}

it.each(["pending", "failed"])(
  "recovers temporary viewing and the %s resume without saving remotely",
  async (status) => {
    const send = vi.fn(async () => {
      throw new Error("offline");
    });
    const saves = createSaveQueue<Locator>({ delay: 60_000, send });
    fixtures.change.mockImplementation((_book, locator) =>
      saves.change(locator),
    );
    const oldResume = { ...resume, locations: { progression: 0.1 } };
    window.history.replaceState(null, "", "/books/book/read/1");
    const first = renderHook((props) => useReadingPosition(props), {
      initialProps: { ...options, href: "one", durableResume: oldResume },
    });
    fixtures.capture.mockReturnValue(resume);
    act(() => first.result.current.noteArrival("move"));
    if (status === "failed") await saves.flush();
    expect(saves.status()).toBe(status === "failed" ? "failed" : "saving");
    act(() =>
      first.result.current.navigateLocation({ kind: "begin", token: 1 }),
    );
    window.history.replaceState(null, "", "/books/book/read/2");
    first.rerender({ ...options, durableResume: oldResume });
    fixtures.capture.mockReturnValue(viewing);
    act(() => first.result.current.noteArrival("address"));
    act(() =>
      first.result.current.navigateLocation({
        kind: "success",
        token: 1,
        locator: viewing,
      }),
    );
    // The new document's address is the one stored for reload.
    first.unmount();
    saves.dispose();
    fixtures.raw = sessionStorage.getItem("tomeshelf-reading-view");
    expect(fixtures.raw).not.toBeNull();
    fixtures.change.mockClear();
    fixtures.capture.mockReturnValue(viewing);
    const { result, rerender } = renderHook(() =>
      useReadingPosition({ ...options, durableResume: oldResume }),
    );
    act(() => result.current.noteArrival("address"));
    rerender();
    expect(result.current.getLocation()).toMatchObject({
      viewing,
      resume,
      mode: "temporary",
    });
    act(() => result.current.recordMove());
    act(() => result.current.flushDeparting());
    expect(fixtures.change).not.toHaveBeenCalled();
  },
);

it("leaving a temporary document preserves the pending ordinary move", () => {
  const { result, rerender } = renderHook(
    (props) => useReadingPosition(props),
    { initialProps: { ...options, href: "one" } },
  );
  fixtures.capture.mockReturnValue(resume);
  act(() => result.current.noteArrival("move"));
  act(() => result.current.navigateLocation({ kind: "begin", token: 1 }));
  window.history.replaceState(null, "", "/books/book/read/2");
  rerender(options);
  fixtures.capture.mockReturnValue(viewing);
  act(() => result.current.noteArrival("address"));
  act(() =>
    result.current.navigateLocation({
      kind: "success",
      token: 1,
      locator: viewing,
    }),
  );
  act(() => result.current.flushDeparting());
  expect(result.current.getLocation()).toMatchObject({
    viewing,
    resume,
    mode: "temporary",
  });
  act(() => result.current.recordMove());
  window.history.replaceState(null, "", "/books/book/read/3");
  rerender({ ...options, href: "three" });
  const third = { href: "three", locations: { progression: 0 } };
  fixtures.capture.mockReturnValue(third);
  act(() => result.current.noteArrival("move"));
  act(() => result.current.flushDeparting());
  expect(result.current.getLocation()).toMatchObject({
    viewing: third,
    resume,
    mode: "temporary",
  });
  expect(fixtures.change.mock.calls).toEqual([["book", resume]]);
});

it("an early move cannot discard a temporary view awaiting identity", () => {
  fixtures.user = undefined;
  fixtures.raw = stored(viewing, { resume, mode: "temporary" });
  const { result, rerender } = renderHook(() => useReadingPosition(options));
  act(() => result.current.noteArrival("address"));
  const move = { ...viewing, locations: { progression: 0.9 } };
  fixtures.capture.mockReturnValue(move);
  act(() => result.current.recordMove());
  fixtures.user = "reader";
  rerender();
  expect(result.current.getLocation()).toMatchObject({
    viewing,
    resume,
    mode: "temporary",
  });
  expect(fixtures.apply).toHaveBeenCalled();
  expect(fixtures.change).not.toHaveBeenCalled();
});

it.each([true, false])(
  "legacy recovery with matching address=%s",
  (matches) => {
    fixtures.raw = stored(viewing);
    if (!matches) fixtures.raw = fixtures.raw.replace("/read/2", "/read/1");
    fixtures.user = undefined;
    const { result, rerender } = renderHook(() => useReadingPosition(options));
    act(() => result.current.noteArrival("address"));
    fixtures.user = "reader";
    rerender();
    expect(result.current.getLocation()).toMatchObject({
      viewing,
      resume: matches ? viewing : resume,
      mode: "normal",
    });
    expect(fixtures.apply).toHaveBeenCalledTimes(matches ? 1 : 0);
    expect(fixtures.change).not.toHaveBeenCalled();
  },
);
