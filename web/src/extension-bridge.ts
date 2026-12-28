import type { QueryClient } from "@tanstack/react-query";
import { excerptsQuery } from "./excerpts-api";
import { attachExcerptSave } from "./extension-excerpts";
import { attachExtensionLocate, type BeginLocate } from "./extension-locate";
import { identityQuery } from "./identity-api";
import type { DocumentPlace } from "./navigator";
import type { PagesController } from "./pages-controller";

let nextRender = 0;

export type ReadyArticle = {
  article: HTMLElement;
  identity: { bookId: string; document: number; render: number };
  live: () => boolean;
  detailOf: (event: Event) => Record<string, unknown> | undefined;
};

export function attachReaderExtensions(
  article: HTMLElement,
  { bookId, n, readingOrder }: DocumentPlace,
  pages: PagesController | null,
  begin: BeginLocate,
  client: QueryClient,
) {
  const address = window.location.href;
  let account: string | undefined;
  let locate: ReturnType<typeof attachExtensionLocate> | undefined;
  let disposeSave: (() => void) | undefined;

  const disposeRender = () => {
    disposeSave?.();
    locate?.dispose();
    delete article.dataset.tomeshelfDocument;
    delete article.dataset.tomeshelfRender;
  };

  const identify = () => {
    const me = client.getQueryState(identityQuery.queryKey);
    const next =
      me?.status === "success" && me.data?.privateExcerpts === true
        ? me.data.username || undefined
        : undefined;
    if (locate && account === next) return;
    disposeRender();
    account = next;
    const render = ++nextRender;
    const live = () =>
      article.isConnected &&
      article.ownerDocument.getElementById(article.id) === article &&
      article.dataset.tomeshelfRender === String(render) &&
      window.location.href === address;
    const ready: ReadyArticle = {
      article,
      identity: { bookId, document: n, render },
      live,
      detailOf(event) {
        const detail: unknown = (event as CustomEvent).detail;
        if (
          event.target === article &&
          live() &&
          detail &&
          typeof detail === "object"
        ) {
          return detail as Record<string, unknown>;
        }
      },
    };
    article.dataset.tomeshelfDocument = String(n);
    article.dataset.tomeshelfRender = String(render);
    locate = attachExtensionLocate(ready, pages, begin);
    // A new account gets a new render number, so requests captured for the
    // previous account cannot be submitted under the new session.
    disposeSave = next
      ? attachExcerptSave(ready, next, readingOrder[n - 1].href, () => {
          void client.invalidateQueries(excerptsQuery(bookId, next));
        })
      : undefined;
  };

  identify();
  const unsubscribe = client.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] === identityQuery.queryKey[0]) identify();
  });
  return {
    end(outcome: "cancel" | "discard") {
      locate?.end(outcome);
    },
    dispose() {
      unsubscribe();
      disposeRender();
    },
  };
}
