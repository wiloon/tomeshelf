import type { ReadingExcerpt } from "./excerpts-api";
import type { Turn } from "./pages";
import type { Locator } from "./position";
import type { NavigationKind } from "./use-reading-position";

// How the next document placement should treat its arrival (ADR-0005).
let intent: NavigationKind = "address";
let target: string | null = null;

// One pending completion. Its token is the same rule as a reading-location
// pending token: a stale arrival cannot settle or consume a newer intent.
let pending: Pending | null = null;
let tokenSeq = 0;

export type NavigationSource =
  | "turn"
  | "contents"
  | "link"
  | "traversal"
  | "return"
  | "excerpt"
  | "history"
  | "bookmark";

export type NavigationCancelReason =
  | "missing-fragment"
  | "failed-load"
  | "unresolved-locator"
  | "superseded"
  | "account-changed";

// The document a navigation addresses, plus the fragment or the start/end
// the arrival has to reach. A turn that stays in the document names the
// spread it showed: `at` is "spread" and `spreadStart` is that spread's
// offset into the article text (0 is the document's first spread).
export type NavigationDestination = {
  path: string;
  fragment: string | null;
  at: "start" | "end" | "spread" | "locator";
  spreadStart?: number;
};

export type NavigationCompletion = {
  source: NavigationSource;
  destination: NavigationDestination;
  direction?: Turn;
};

export type NavigationReport =
  | ({ outcome: "complete" } & NavigationCompletion)
  | ({
      outcome: "cancel";
      reason: NavigationCancelReason;
    } & NavigationCompletion);

export type NavigationPlacement = {
  path: string;
  fragment: string | null;
  fragmentFound: boolean;
  placed: "start" | "end" | "fragment" | "locator" | "unresolved";
};

export type ExcerptTarget = Pick<ReadingExcerpt, "range" | "text"> & {
  account: string;
  onUnavailable?: (token: number) => void;
};

export type HistoryTarget = {
  account: string;
  bookId: string;
  writeOrder: number;
  directEntry: boolean;
  onUnavailable?: (token: number) => void;
};

export type LocatorMove = {
  valid: () => boolean;
  commit?: (locator: Locator) => void;
};

type Pending = NavigationCompletion & {
  token: number;
  locator?: Locator;
  excerpt?: ExcerptTarget;
  history?: HistoryTarget;
  locatorPlacement?: LocatorMove;
  recordJump?: (arrival: Locator) => void;
};

const listeners = new Set<(report: NavigationReport) => void>();

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function place(href: string): string {
  const url = new URL(href, window.location.href);
  return `${safeDecode(url.pathname)}${safeDecode(url.hash)}`;
}

export function isCurrentNavigationAddress(href: string): boolean {
  return place(href) === place(window.location.href);
}

function placePath(href: string): string {
  return safeDecode(new URL(href, window.location.href).pathname);
}

function destinationOf(
  href: string,
  at: "start" | "end",
): NavigationDestination {
  const url = new URL(href, window.location.href);
  const raw = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  return {
    path: safeDecode(url.pathname),
    fragment: raw ? safeDecode(raw) : null,
    at,
  };
}

function isReadingDocument(href: string): boolean {
  return /\/books\/[^/]+\/read\/\d+\/?$/.test(placePath(href));
}

function described(current: Pending): NavigationCompletion {
  const completion: NavigationCompletion = {
    source: current.source,
    destination: current.destination,
  };
  if (current.direction) completion.direction = current.direction;
  return completion;
}

function emit(report: NavigationReport): void {
  for (const listener of listeners) listener(report);
}

function supersede(): void {
  const current = pending;
  if (!current) return;
  pending = null;
  emit({ outcome: "cancel", reason: "superseded", ...described(current) });
}

export function subscribeNavigationReports(
  listener: (report: NavigationReport) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The addressed document's decoded pathname, shared with arrival matching.
export function navigationDocumentPath(href: string): string {
  return placePath(href);
}

// Marks the next placement as arriving through an explicit navigation to
// `href`. The mark is dropped when the navigation goes nowhere (the address
// already is `href`) and when the placement that takes it is at another
// document, so a later re-layout never reads it as an arrival. Pathname
// alone decides "another document": a cross-document link's hash may land
// after the first placement run.
//
// `force` keeps the mark when the router has already updated the address
// before the click handler runs (article links in capture/bubble order).
// `source` arms a completion for that navigation. A direct address has none.
// Returns the completion token when one was armed.
export function setNavigationIntent(
  kind: NavigationKind,
  href?: string,
  opts?: {
    force?: boolean;
    source?: NavigationSource;
    direction?: Turn;
    at?: "start" | "end";
    locator?: Locator;
    excerpt?: ExcerptTarget;
    history?: HistoryTarget;
    locatorPlacement?: LocatorMove;
    recordJump?: (arrival: Locator) => void;
  },
): number | null {
  const token = ++tokenSeq;
  if (!opts?.force && href !== undefined && isCurrentNavigationAddress(href)) {
    intent = "address";
    target = null;
    supersede();
    return null;
  }
  intent = kind;
  target = href === undefined ? null : place(href);
  supersede();
  if (kind === "move" && href !== undefined && opts?.source) {
    pending = {
      token,
      source: opts.source,
      direction: opts.direction,
      destination: {
        ...destinationOf(href, opts.at ?? "start"),
        ...(opts.locator || opts.excerpt ? { at: "locator" as const } : {}),
      },
      locator: opts.locator,
      excerpt: opts.excerpt,
      history: opts.history,
      locatorPlacement: opts.locatorPlacement,
      recordJump: opts.recordJump,
    };
    return token;
  }
  return null;
}

// Recovery can outlive its cancelled intent while the router restores the URL.
export function isLatestNavigation(token: number): boolean {
  return token === tokenSeq;
}

export function takeNavigationIntent(): NavigationKind {
  // Placement on another document leaves the mark for the real arrival.
  if (
    target !== null &&
    placePath(target) !== placePath(window.location.href)
  ) {
    return "address";
  }
  const kind = intent;
  intent = "address";
  target = null;
  return kind;
}

// Token of the pending intent for this document, or null when the arrival
// is not the one still waiting. Does not consume it.
export function pendingNavigationToken(path: string): number | null {
  if (!pending || pending.destination.path !== path) return null;
  return pending.token;
}

export function pendingNavigationLocator(token: number): Locator | undefined {
  return pending?.token === token ? pending.locator : undefined;
}

export function pendingNavigationExcerpt(
  token: number,
): ExcerptTarget | undefined {
  return pending?.token === token ? pending.excerpt : undefined;
}

export function pendingNavigationHistory(
  token: number,
): HistoryTarget | undefined {
  return pending?.token === token ? pending.history : undefined;
}

export function clearTraversalIntent(path: string): void {
  if (pending?.source === "traversal" && pending.destination.path === path) {
    pending = null;
  }
}

// Where the pending move opens this document. A fragment is placed on its
// own. Nothing pending leaves placement to the caller. Does not consume it,
// so cancelling the move discards the placement with it.
export function pendingNavigationAt(path: string): "start" | "end" | null {
  if (!pending || pending.destination.path !== path) return null;
  if (pending.destination.fragment !== null) return null;
  if (pending.destination.at === "end") return "end";
  if (pending.destination.at === "start") return "start";
  return null;
}

// Settles `token` when this placement is the one it addressed. A different
// token, document or fragment leaves the newer intent pending.
export function finishNavigationArrival(
  token: number,
  placement: NavigationPlacement,
  onComplete?: (
    completion: NavigationCompletion,
    recordJump?: Pending["recordJump"],
  ) => void,
): NavigationReport["outcome"] | undefined {
  const current = pending;
  if (!current || current.token !== token) return;
  if (current.destination.path !== placement.path) return;
  const wanted = current.destination.fragment;
  if (placement.fragment !== wanted) return;
  const expected = wanted ? "fragment" : current.destination.at;
  const failure =
    current.locatorPlacement && !current.locatorPlacement.valid()
      ? "account-changed"
      : expected === "locator" && placement.placed === "unresolved"
        ? "unresolved-locator"
        : wanted &&
            (!placement.fragmentFound || placement.placed !== "fragment")
          ? "missing-fragment"
          : null;
  if (!failure && placement.placed !== expected) return;
  pending = null;
  const completion = described(current);
  if (failure) {
    emit({ outcome: "cancel", reason: failure, ...completion });
    current.excerpt?.onUnavailable?.(token);
    current.history?.onUnavailable?.(token);
    return "cancel";
  }
  onComplete?.(
    completion,
    current.locatorPlacement?.commit ?? current.recordJump,
  );
  emit({ outcome: "complete", ...completion });
  return "complete";
}

// A successful turn that stayed in the document. The spread is already
// showing, so this completes immediately. The position save stays on the
// reader's existing move path.
export function reportResolvedTurn(
  direction: Turn,
  destination: NavigationDestination,
): void {
  ++tokenSeq;
  supersede();
  emit({ outcome: "complete", source: "turn", direction, destination });
}

// A document that failed to load never arrives. Another document's intent
// stays pending. A token limits this to the intent that requested the
// failure, so a newer move to the same document is left alone.
export function cancelNavigationLoad(
  href: string,
  token?: number,
  reason: NavigationCancelReason = "failed-load",
): boolean {
  const current = pending;
  if (!current || current.destination.path !== placePath(href)) return false;
  if (token !== undefined && current.token !== token) return false;
  intent = "address";
  target = null;
  pending = null;
  emit({ outcome: "cancel", reason, ...described(current) });
  current.excerpt?.onUnavailable?.(current.token);
  current.history?.onUnavailable?.(current.token);
  return true;
}

// Back/Forward, including a fragment-only one. Capture runs before the
// router's bubble listener, so the intent is pending when placement runs.
// Reader links push their own keyed entries through the router.
function noteBrowserTraversal(): void {
  const destination = isReadingDocument(window.location.href)
    ? destinationOf(window.location.href, "start")
    : null;
  const token = ++tokenSeq;
  // A traversal never inherits an unsettled explicit move's save intent.
  intent = "address";
  target = null;
  supersede();
  if (!destination) return;
  pending = {
    token,
    source: "traversal",
    destination,
  };
}

const traversalSlot = "__tomeshelfNoteTraversal";
const traversalBound = "__tomeshelfTraversalBound";

function bindTraversal(): void {
  const host = window as unknown as Record<string, unknown>;
  host[traversalSlot] = noteBrowserTraversal;
  if (host[traversalBound]) return;
  host[traversalBound] = true;
  window.addEventListener(
    "popstate",
    () => {
      const note = (window as unknown as Record<string, unknown>)[
        traversalSlot
      ];
      if (typeof note === "function") note();
    },
    true,
  );
}

bindTraversal();
