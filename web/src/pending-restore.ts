import type { ReadingLocation } from "./location-state";
import type { Locator } from "./position";

export type PendingRestore = {
  bookId: string;
  locator: Locator | null;
  error: boolean;
};

export type HistoryPoint = {
  locator: Locator;
  writeOrder?: number;
  endpoint?: true;
};

export type HistoryPath = {
  points: HistoryPoint[];
  cursor: number;
  seeded: boolean;
};

export type HistoryReturnState = {
  account: string;
  bookId: string;
  address: string;
  location: ReadingLocation;
  path?: HistoryPath;
  pruned: boolean;
};

// In-memory only: a resume replace happens in the same page load.
let pending: PendingRestore | null = null;
let historyReturn: HistoryReturnState | null = null;

export function stashPendingRestore(next: PendingRestore): void {
  pending = next;
  historyReturn = null;
}

export function takePendingRestore(bookId: string): PendingRestore | null {
  if (!pending || pending.bookId !== bookId) {
    return null;
  }
  const out = pending;
  pending = null;
  return out;
}

export function saveHistoryReturn(
  state: Omit<HistoryReturnState, "pruned">,
): void {
  historyReturn = { ...state, pruned: false };
}

export function markHistoryReturnPruned(account: string, bookId: string): void {
  if (historyReturn?.account === account && historyReturn.bookId === bookId) {
    historyReturn = { ...historyReturn, pruned: true };
  }
}

export function peekHistoryReturn(
  account: string | undefined,
  bookId: string,
): HistoryReturnState | null {
  if (
    !account ||
    !historyReturn ||
    historyReturn.account !== account ||
    historyReturn.bookId !== bookId
  )
    return null;
  return historyReturn;
}

export function hasHistoryReturn(bookId: string, address: string): boolean {
  return historyReturn?.bookId === bookId && historyReturn.address === address;
}

export function consumeHistoryReturn(
  account: string,
  bookId: string,
  address?: string,
): HistoryReturnState | null {
  const current = peekHistoryReturn(account, bookId);
  if (!current || (address !== undefined && current.address !== address))
    return null;
  historyReturn = null;
  return current;
}

export function clearHistoryReturn(): void {
  historyReturn = null;
}
