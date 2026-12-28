import type { ReadyArticle } from "./extension-bridge";
import { eventTargetIsEditable } from "./pages";
import type { PagesController } from "./pages-controller";
import { resolveBlockCharacter } from "./position";

const timeoutMs = 5000;
let nextToken = 0;

type Outcome = "success" | "cancel" | "discard";
export type BeginLocate = (
  article: HTMLElement,
  token: number,
) => ((outcome: Outcome) => void) | undefined;

export function attachExtensionLocate(
  { article, identity, live, detailOf }: ReadyArticle,
  pages: PagesController | null,
  begin: BeginLocate,
) {
  let pending: {
    ack: typeof identity & { requestId: string; token: number };
    finish: (outcome: Outcome) => void;
    timer: number;
    input: AbortController;
  } | null = null;

  function end(outcome: Outcome) {
    const transaction = pending;
    if (!transaction) return;
    pending = null;
    window.clearTimeout(transaction.timer);
    transaction.input.abort();
    if (!live()) outcome = "discard";
    if (outcome === "cancel") pages?.settle();
    transaction.finish(outcome);
  }

  function onBegin(event: Event) {
    const detail = detailOf(event);
    if (
      pending ||
      detail?.render !== identity.render ||
      typeof detail.requestId !== "string" ||
      !detail.requestId
    )
      return;
    pages?.settle();
    const token = ++nextToken;
    const finish = begin(article, token);
    if (!finish) return;
    const ack = { ...identity, requestId: detail.requestId, token };
    pending = {
      ack,
      finish,
      input: watchNavigation(),
      timer: window.setTimeout(() => end("cancel"), timeoutMs),
    };
    article.dispatchEvent(
      new CustomEvent("tomeshelf:locate-ack", { detail: { ...ack } }),
    );
  }

  function onFinish(event: Event) {
    const detail = detailOf(event);
    if (
      !detail ||
      !pending ||
      !Object.entries(pending.ack).every(
        ([key, value]) => detail[key] === value,
      )
    )
      return;
    if (event.type === "tomeshelf:locate-cancel") {
      end("cancel");
      return;
    }
    pages?.settle();
    const point = resolveBlockCharacter(article, detail.block, detail.offset);
    if (!point) {
      end("cancel");
      return;
    }
    if (pages) pages.applyClicked(point.node, point.offset);
    end(!pages || pages.clicked() ? "success" : "cancel");
  }

  function watchNavigation() {
    const input = new AbortController();
    const options = { signal: input.signal };
    window.addEventListener("popstate", () => end("discard"), options);
    if (pages) return input;
    // Interrupt before the browser scrolls. A scroll event alone cannot
    // distinguish native scrolling from an extension's reveal.
    const scrollInput = (event: Event) => {
      if (event.isTrusted && !event.defaultPrevented) end("discard");
    };
    window.addEventListener("wheel", scrollInput, {
      ...options,
      passive: false,
    });
    window.addEventListener("touchmove", scrollInput, {
      ...options,
      passive: false,
    });
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          !eventTargetIsEditable(event.target) &&
          /^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(event.key)
        )
          scrollInput(event);
      },
      options,
    );
    return input;
  }

  article.addEventListener("tomeshelf:locate-begin", onBegin);
  article.addEventListener("tomeshelf:locate-complete", onFinish);
  article.addEventListener("tomeshelf:locate-cancel", onFinish);
  article.dataset.tomeshelfLocate = "1";
  return {
    end,
    dispose() {
      end("discard");
      delete article.dataset.tomeshelfLocate;
      article.removeEventListener("tomeshelf:locate-begin", onBegin);
      article.removeEventListener("tomeshelf:locate-complete", onFinish);
      article.removeEventListener("tomeshelf:locate-cancel", onFinish);
    },
  };
}
