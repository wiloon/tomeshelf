import { afterEach, expect, test, vi } from "vitest";
import {
  attachPagesController,
  type PagesController,
  type PagesMove,
} from "./pages-controller";

// jsdom has no layout. The fake reports three columns so a turn can succeed;
// the controller's own gesture handlers still decide the direction.
vi.mock("./spread-layout", () => {
  const lines = [
    { start: 0, end: 10, col: 0, top: 0 },
    { start: 20, end: 30, col: 1, top: 0 },
    { start: 40, end: 50, col: 2, top: 0 },
  ];
  return {
    createSpreadLayout: () => {
      let column = 0;
      const inRange = (
        c0: number,
        c1: number,
        limit = Number.POSITIVE_INFINITY,
      ) =>
        lines
          .filter((line) => line.col >= c0 && line.col <= c1)
          .slice(0, limit);
      return {
        show: (start: { key: number } | null) => {
          column = start
            ? (lines.find((line) => line.start === start.key)?.col ?? 0)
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

let now = 0;
vi.spyOn(performance, "now").mockImplementation(() => now);

afterEach(() => {
  document.body.innerHTML = "";
  now += 1000;
});

function mount(): {
  article: HTMLElement;
  controller: PagesController;
  moves: Array<PagesMove["source"] | "next" | "previous">;
} {
  const host = document.createElement("div");
  const article = document.createElement("article");
  article.id = "tomeshelf-content";
  host.append(article);
  document.body.append(host);
  const moves: ReturnType<typeof mount>["moves"] = [];
  const controller = attachPagesController({
    article,
    availableWidth: () => 800,
    textWidthRem: () => 40,
    spread: () => "single",
    wheelTurnsPages: () => true,
    repeatedLines: () => 0,
    onExhausted: () => {},
    onMove: (move) => {
      moves.push(move.source === "page-turn" ? move.direction : move.source);
    },
  });
  return { article, controller, moves };
}

async function reported(
  run: (controller: PagesController, article: HTMLElement) => void,
): Promise<ReturnType<typeof mount>["moves"]> {
  const { article, controller, moves } = mount();
  run(controller, article);
  await Promise.resolve();
  controller.destroy();
  return moves;
}

test("toolbar, keyboard, wheel and touch report forward and backward turns", async () => {
  expect(await reported((controller) => controller.turn("next"))).toEqual([
    "next",
  ]);
  expect(
    await reported((controller) => {
      controller.turn("next");
      controller.turn("previous");
    }),
  ).toEqual(["next", "previous"]);

  expect(
    await reported((_controller, article) => {
      article.ownerDocument.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    }),
  ).toEqual(["next"]);
  expect(
    await reported((controller, article) => {
      controller.turn("next");
      article.ownerDocument.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    }),
  ).toEqual(["next", "previous"]);

  const wheel = (article: HTMLElement, deltaY: number) => {
    now += 1000;
    article.dispatchEvent(
      new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }),
    );
  };
  expect(await reported((_controller, article) => wheel(article, 40))).toEqual([
    "next",
  ]);
  expect(
    await reported((controller, article) => {
      controller.turn("next");
      wheel(article, -40);
    }),
  ).toEqual(["next", "previous"]);

  const touch = (article: HTMLElement, from: number, to: number) => {
    const point = (type: string, x: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const touchPoint = { clientX: x, clientY: 20 };
      Object.defineProperty(event, "touches", { value: [touchPoint] });
      Object.defineProperty(event, "changedTouches", { value: [touchPoint] });
      article.dispatchEvent(event);
    };
    point("touchstart", from);
    point("touchend", to);
  };
  expect(
    await reported((_controller, article) => touch(article, 200, 40)),
  ).toEqual(["next"]);
  expect(
    await reported((controller, article) => {
      controller.turn("next");
      touch(article, 40, 200);
    }),
  ).toEqual(["next", "previous"]);
});

test("scroll alignment reports a scroll move", async () => {
  const { article, controller, moves } = mount();
  let left = 0;
  Object.defineProperty(article, "scrollLeft", {
    configurable: true,
    get: () => left,
    set: (value: number) => {
      left = value;
    },
  });
  article.scrollLeft = 80;
  article.dispatchEvent(new Event("scroll"));
  await new Promise((resolve) => setTimeout(resolve, 80));
  controller.destroy();
  expect(moves).toEqual(["scroll"]);
});
