import { historyAccount } from "./identity-api";
import { sameLocation } from "./location-state";
import type { Locator } from "./position";

export type HistorySource =
  "click" | "page-turn" | "scroll" | "jump-departure" | "jump-arrival";
export type HistoryWriter = (locator: Locator, source: HistorySource) => void;
export type HistoryIdentity = { username?: string; privateHistory?: boolean };

export function recordHistoryJump(
  writer: HistoryWriter | undefined,
  departure: Locator | undefined,
  arrival: Locator,
): boolean {
  if (departure && sameLocation(departure, arrival)) return false;
  if (departure) writer?.(departure, "jump-departure");
  writer?.(arrival, "jump-arrival");
  return true;
}

type Write = { locator: Locator; body: string };
type BookQueue = { pending: Write[]; accepted?: Locator };
const backoff = [125, 250];
const unavailable = new Set([0, 401, 403, 405, 410, 501]);

export function historyURL(bookId: string) {
  return `/api/books/${encodeURIComponent(bookId)}/history`;
}

export function createHistoryQueue(tabId: string) {
  let account: string | undefined;
  let session = new AbortController();
  let sequence = 0;
  const books = new Map<string, BookQueue>();
  const listeners = new Set<(account: string, bookId: string) => void>();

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

  async function drain(
    bookId: string,
    owner: string,
    book: BookQueue,
    signal: AbortSignal,
  ) {
    const url = historyURL(bookId);
    for (
      let head = book.pending[0];
      head && !signal.aborted;
      head = book.pending[0]
    ) {
      if ((await send(url, head.body, signal)) && !signal.aborted) {
        book.accepted = head.locator;
        for (const listener of listeners) listener(owner, bookId);
      }
      book.pending.shift();
    }
  }

  return {
    identify(identity?: HistoryIdentity) {
      const next = historyAccount(identity);
      if (account === next) return;
      discard();
      account = next;
      session = new AbortController();
    },
    subscribe(listener: (account: string, bookId: string) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    writer(bookId: string): HistoryWriter | undefined {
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
          void drain(bookId, expectedAccount, book, signal);
      };
    },
  };
}
