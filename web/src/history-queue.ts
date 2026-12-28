import { sameLocation } from "./location-state";
import type { Locator } from "./position";

export type HistorySource =
  "click" | "page-turn" | "scroll" | "jump-departure" | "jump-arrival";
type Writer = (locator: Locator, source: HistorySource) => void;
export type HistoryIdentity = { username?: string; privateHistory?: boolean };

type Write = { locator: Locator; body: string };
type BookQueue = { pending: Write[]; accepted?: Locator };
const backoff = [125, 250];
const unavailable = new Set([0, 401, 403, 404, 405, 410, 501]);

export function createHistoryQueue(tabId: string) {
  let account: string | undefined;
  let session = new AbortController();
  let sequence = 0;
  const books = new Map<string, BookQueue>();

  function discard() {
    session.abort();
    books.clear();
  }

  async function send(url: string, body: string, signal: AbortSignal) {
    for (let attempt = 0; !signal.aborted; attempt += 1) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "manual",
        signal,
        body,
      }).catch(() => undefined);
      if (signal.aborted) return false;
      const status = response?.status;
      if (status === 204) return true;
      if (status !== undefined && (response?.ok || unavailable.has(status))) {
        discard();
        return false;
      }
      if (
        status !== undefined &&
        status < 500 &&
        status !== 408 &&
        status !== 429
      )
        return false;
      const delay = backoff[attempt];
      if (delay === undefined) return false;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return false;
  }

  async function drain(url: string, book: BookQueue, signal: AbortSignal) {
    for (
      let head = book.pending[0];
      head && !signal.aborted;
      head = book.pending[0]
    ) {
      if (await send(url, head.body, signal)) book.accepted = head.locator;
      book.pending.shift();
    }
  }

  return {
    identify(identity?: HistoryIdentity) {
      const next =
        identity?.privateHistory === true &&
        typeof identity.username === "string"
          ? identity.username || undefined
          : undefined;
      if (account === next) return;
      discard();
      account = next;
      session = new AbortController();
    },
    writer(bookId: string): Writer | undefined {
      const expectedAccount = account;
      const { signal } = session;
      if (!expectedAccount || signal.aborted) return;
      return (locator, source) => {
        if (signal.aborted) return;
        let book = books.get(bookId);
        if (!book) {
          book = { pending: [] };
          books.set(bookId, book);
        }
        const last = book.pending.at(-1)?.locator ?? book.accepted;
        if (last && sameLocation(last, locator)) return;
        const body = JSON.stringify({
          ...locator,
          source,
          expectedAccount,
          tabId,
          sequence: ++sequence,
        });
        book.pending.push({ locator, body });
        if (book.pending.length === 1)
          void drain(
            `/api/books/${encodeURIComponent(bookId)}/history`,
            book,
            signal,
          );
      };
    },
  };
}
