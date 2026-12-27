import type { Turn } from "./pages";
import type { NavigationKind } from "./use-reading-position";

// How the next document placement should treat its arrival (ADR-0005).
let intent: NavigationKind = "address";
let target: string | null = null;

// One pending completion. Its token is the same rule as a reading-location
// pending token: a stale arrival cannot settle or consume a newer intent.
// Completing here does not enter temporary navigation; #369 does that.
let pending: Pending | null = null;
let tokenSeq = 0;

export type NavigationSource = "turn" | "contents" | "link" | "traversal";

export type NavigationCancelReason =
  "missing-fragment" | "failed-load" | "superseded";

// The document a navigation addresses, plus the fragment or the start/end
// the arrival has to reach. A turn that stays in the document names the
// spread it showed: `at` is "spread" and `spreadStart` is that spread's
// offset into the article text (0 is the document's first spread).
export type NavigationDestination = {
  path: string;
  fragment: string | null;
  at: "start" | "end" | "spread";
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
  placed: "start" | "end" | "fragment";
};

type Pending = NavigationCompletion & { token: number };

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
  },
): number | null {
  if (
    !opts?.force &&
    href !== undefined &&
    place(href) === place(window.location.href)
  ) {
    intent = "address";
    target = null;
    supersede();
    return null;
  }
  intent = kind;
  target = href === undefined ? null : place(href);
  supersede();
  if (kind === "move" && href !== undefined && opts?.source) {
    const token = ++tokenSeq;
    pending = {
      token,
      source: opts.source,
      direction: opts.direction,
      destination: destinationOf(href, opts.at ?? "start"),
    };
    return token;
  }
  return null;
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
): void {
  const current = pending;
  if (!current || current.token !== token) return;
  if (current.destination.path !== placement.path) return;
  const wanted = current.destination.fragment;
  if (wanted) {
    if (placement.fragment === null || placement.fragment !== wanted) return;
    if (ownedTraversal === token) ownedTraversal = null;
    if (
      current.source === "link" &&
      samePlace(
        current.destination,
        destinationOf(window.location.href, "start"),
      )
    ) {
      stampFragmentEntry(token);
    }
    if (!placement.fragmentFound || placement.placed !== "fragment") {
      pending = null;
      emit({
        outcome: "cancel",
        reason: "missing-fragment",
        ...described(current),
      });
      return;
    }
  } else if (
    placement.fragment !== null ||
    placement.placed !== current.destination.at
  ) {
    return;
  }
  pending = null;
  emit({ outcome: "complete", ...described(current) });
}

// A successful turn that stayed in the document. The spread is already
// showing, so this completes immediately. The position save stays on the
// reader's existing move path. #369 reads the direction and spread.
export function reportResolvedTurn(
  direction: Turn,
  destination: NavigationDestination,
): void {
  supersede();
  emit({ outcome: "complete", source: "turn", direction, destination });
}

// A document that failed to load never arrives. Another document's intent
// stays pending. A token limits this to the intent that requested the
// failure, so a newer move to the same document is left alone.
export function cancelNavigationLoad(href: string, token?: number): void {
  const current = pending;
  if (!current || current.destination.path !== placePath(href)) return;
  if (token !== undefined && current.token !== token) return;
  pending = null;
  emit({ outcome: "cancel", reason: "failed-load", ...described(current) });
}

function samePlace(
  a: NavigationDestination,
  b: NavigationDestination,
): boolean {
  return a.path === b.path && a.fragment === b.fragment;
}

const fragmentEntryKey = "__tomeshelfFragmentEntry";

// Native fragment clicks push a history entry with no state (null in browsers,
// undefined in jsdom). Stamping it once the click's entry arrives distinguishes
// it from a later click to the same address when Back returns to it.
function isEmptyHistoryState(state: unknown): boolean {
  return state === null || state === undefined;
}

function stampFragmentEntry(token: number): void {
  if (!isEmptyHistoryState(window.history.state)) return;
  try {
    History.prototype.replaceState.call(
      window.history,
      { [fragmentEntryKey]: token },
      "",
      window.location.href,
    );
  } catch {
    // Ignore restricted history implementations.
  }
}

// A fragment click lets the browser change the URL. jsdom then fires
// popstate for that click two tasks later: the navigation, then the event.
// The token marks that popstate as the click's own navigation, tied to the
// click's destination and freshly pushed (null-state) history entry so a
// queued Back/Forward to another document or an earlier entry is never
// suppressed. A timer queued during the click runs before those tasks, so
// the release is queued from a microtask and then one task further.
let ownedTraversal: number | null = null;

function queueNavigationTask(task: () => void): void {
  if (typeof setImmediate === "function") {
    setImmediate(task);
    return;
  }
  setTimeout(task, 0);
}

export function retainPendingTraversal(token: number): void {
  ownedTraversal = token;
  queueMicrotask(() => {
    queueNavigationTask(() => {
      queueNavigationTask(() => {
        if (ownedTraversal === token) ownedTraversal = null;
      });
    });
  });
}

// Back/Forward, including a fragment-only one. Capture runs before the
// router's bubble listener, so the intent is pending when placement runs.
// The move mark is left alone: traversal keeps today's arrival save.
// Only a popstate for the armed fragment click's own fresh history entry is
// suppressed; any other Back/Forward supersedes the pending intent.
export function noteBrowserTraversal(event?: PopStateEvent): void {
  const destination = isReadingDocument(window.location.href)
    ? destinationOf(window.location.href, "start")
    : null;
  const state = event ? event.state : window.history.state;
  if (
    pending &&
    ownedTraversal === pending.token &&
    destination &&
    samePlace(pending.destination, destination) &&
    isEmptyHistoryState(state)
  ) {
    const token = pending.token;
    ownedTraversal = null;
    stampFragmentEntry(token);
    return;
  }
  ownedTraversal = null;
  supersede();
  if (!destination) return;
  pending = {
    token: ++tokenSeq,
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
    (event) => {
      const note = (window as unknown as Record<string, unknown>)[
        traversalSlot
      ];
      if (typeof note === "function") note(event);
    },
    true,
  );
}

bindTraversal();
