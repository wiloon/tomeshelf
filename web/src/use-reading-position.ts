import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useIdentity } from "./auth";
import {
  initialLocation,
  type LocationAction,
  type LocationState,
  transitionLocation,
} from "./location-state";
import { contentId } from "./navigator";
import {
  applyLocator,
  captureLocator,
  type Locator,
  type PagesRestore,
} from "./position";
import { usePositionQueue } from "./position-queue";
import {
  discardReloadView,
  recoveryLocation,
  saveReloadView,
  takeReloadView,
} from "./position-recovery";
import type { Layout } from "./settings";

function contentEl(): HTMLElement | null {
  const el = document.getElementById(contentId);
  return el instanceof HTMLElement ? el : null;
}

export type NavigationKind = "restore" | "address" | "move";

// Tracks and restores the reading position for the open book (ADR-0020).
export function useReadingPosition({
  bookId,
  href,
  layout,
  enabled,
  pagesRestore,
  loadSettled,
  durableResume,
}: {
  bookId: string;
  href: string;
  layout: Layout;
  enabled: boolean;
  pagesRestore: () => PagesRestore | null;
  loadSettled: boolean;
  durableResume: Locator | null | undefined;
}) {
  const queue = usePositionQueue();
  const me = useIdentity();
  const user = useRef(me.data?.username);
  user.current = me.isSuccess ? me.data.username : undefined;
  const [initialView] = useState(takeReloadView);
  const recovery = useRef(initialView);
  const address = useRef(window.location.href);
  const arrived = useRef(false);
  const needsPersist = useRef(false);
  const location = useRef<LocationState | null>(null);
  const persist = useCallback(() => {
    needsPersist.current = true;
    if (
      location.current &&
      user.current &&
      recovery.current === null &&
      address.current === window.location.href
    ) {
      needsPersist.current = false;
      saveReloadView({
        user: user.current,
        address: window.location.href,
        locator: location.current.viewing,
        resume: location.current.resume,
        mode: location.current.mode,
      });
    } else if (recovery.current === null && !user.current) {
      discardReloadView();
    }
  }, []);
  const restoring = useRef(false);
  // Programmatic scroll/spread offset the reader last set; matching events
  // are ignored so restore, alignment and re-layout never count as a move.
  const ignoreScrollY = useRef<number | null>(null);
  const moved = useRef(false);
  const activeLocator = useRef<Locator | null>(null);
  // The tab remembers every settled view even when there is no remote move.
  const currentView = useRef<Locator | null>(null);
  const hrefRef = useRef(href);
  const layoutRef = useRef(layout);
  const bookIdRef = useRef(bookId);
  const pagesRestoreRef = useRef(pagesRestore);
  hrefRef.current = href;
  layoutRef.current = layout;
  bookIdRef.current = bookId;
  pagesRestoreRef.current = pagesRestore;

  const suppressUntil = useRef(0);

  const markProgrammatic = useCallback(() => {
    ignoreScrollY.current = window.scrollY;
  }, []);

  const capture = useCallback((): Locator | null => {
    const content = contentEl();
    if (!content) {
      return null;
    }
    // In the pages layout the controller has already placed the spread
    // start's marker and set the scroll end (ADR-0005).
    const pages =
      layoutRef.current === "pages" ? pagesRestoreRef.current() : null;
    return captureLocator(
      content,
      hrefRef.current,
      layoutRef.current,
      pages?.progression(),
      pages?.clicked(),
    );
  }, []);

  const schedule = useCallback(
    (locator: Locator) => {
      recovery.current = null;
      activeLocator.current = locator;
      currentView.current = locator;
      location.current = location.current
        ? transitionLocation(location.current, { kind: "move", locator })
        : initialLocation(locator);
      persist();
      moved.current = true;
      if (location.current.mode === "normal")
        queue.change(bookIdRef.current, location.current.resume);
    },
    [queue, persist],
  );

  const recordMove = useCallback(() => {
    const locator = capture();
    if (locator) {
      schedule(locator);
    }
  }, [capture, schedule]);

  // Applies a restored Locator. Does not count as the reader moving.
  const applyRestore = useCallback(
    (content: HTMLElement, locator: Locator) => {
      restoring.current = true;
      moved.current = false;
      activeLocator.current = locator;
      applyLocator(
        content,
        locator,
        layoutRef.current,
        pagesRestoreRef.current() ?? undefined,
      );
      markProgrammatic();
      restoring.current = false;
    },
    [markProgrammatic],
  );

  // Runs fn without treating scroll as the reader moving.
  const withoutCapture = useCallback(
    (fn: () => void) => {
      restoring.current = true;
      fn();
      markProgrammatic();
      restoring.current = false;
    },
    [markProgrammatic],
  );

  const rememberView = useCallback(() => {
    const locator = capture();
    if (
      locator &&
      arrived.current &&
      address.current === window.location.href
    ) {
      currentView.current = locator;
      if (location.current && location.current.pending === undefined) {
        location.current = { ...location.current, viewing: locator };
      }
      persist();
      return locator;
    }
    return null;
  }, [capture, persist]);

  const syncLocator = useCallback(() => {
    const locator = rememberView();
    if (locator && activeLocator.current) activeLocator.current = locator;
  }, [rememberView]);

  const reapplyLocator = useCallback((): boolean => {
    const locator = activeLocator.current;
    const content = contentEl();
    if (!locator || !content) {
      return false;
    }
    restoring.current = true;
    applyLocator(
      content,
      locator,
      layoutRef.current,
      pagesRestoreRef.current() ?? undefined,
    );
    markProgrammatic();
    restoring.current = false;
    rememberView();
    return true;
  }, [markProgrammatic, rememberView]);

  // Flush before the next document's layout effect records its arrival.
  useLayoutEffect(() => {
    const previousHref = href;
    const previousBookId = bookId;
    return () => {
      if (!moved.current || !activeLocator.current) {
        return;
      }
      if (
        hrefRef.current === previousHref &&
        bookIdRef.current === previousBookId
      ) {
        return;
      }
      if (
        location.current?.mode === "normal" &&
        location.current.pending === undefined
      ) {
        queue.change(previousBookId, location.current.resume);
      }
      queue.hidden();
      moved.current = false;
      activeLocator.current = null;
    };
  }, [href, bookId, queue]);

  // Arrival through an explicit navigation is a move.
  const noteArrival = useCallback(
    (kind: NavigationKind) => {
      const changedAddress = address.current !== window.location.href;
      if (changedAddress || kind !== "address") {
        recovery.current = null;
      }
      address.current = window.location.href;
      arrived.current = true;
      if (kind !== "move") {
        moved.current = false;
        if (kind === "address" && changedAddress) activeLocator.current = null;
        rememberView();
        return;
      }
      // Fragment scrollIntoView is synchronous; capture now so a follow-up
      // placement effect (hash settling) cannot race an empty article.
      recordMove();
    },
    [recordMove, rememberView],
  );

  // Arrival may precede the identity response. A move clears the candidate
  // immediately, so late identity can only persist the view the user chose.
  useEffect(() => {
    if (address.current !== window.location.href) {
      if (recovery.current !== null) {
        recovery.current = null;
        discardReloadView();
      }
      return;
    }
    if (
      !needsPersist.current ||
      !me.isSuccess ||
      !loadSettled ||
      !arrived.current ||
      !currentView.current
    )
      return;
    const content = contentEl();
    if (!content || currentView.current.href !== href) return;
    const recovered = recoveryLocation(
      recovery.current,
      me.data.username,
      window.location.href,
      href,
    );
    if (!recovered && !location.current && durableResume === undefined) return;
    recovery.current = null;
    if (recovered) {
      location.current = recovered;
      applyRestore(content, recovered.viewing);
    } else if (!location.current) {
      location.current = initialLocation(
        currentView.current,
        durableResume ?? currentView.current,
      );
    }
    rememberView();
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onScroll = () => {
      if (restoring.current || performance.now() < suppressUntil.current) {
        return;
      }
      if (
        ignoreScrollY.current !== null &&
        ignoreScrollY.current === window.scrollY
      ) {
        ignoreScrollY.current = null;
        return;
      }
      ignoreScrollY.current = null;
      if (layoutRef.current === "pages") {
        return;
      }
      recordMove();
    };

    // In the pages layout the controller reports moves itself: a turn, or a
    // scroll the reader did not make once it is aligned (ADR-0010).

    // Hide and pagehide are handled by the app-level queue, which sends only
    // what is still pending; nothing is re-captured here.
    // The article may not exist yet (the document is still loading), and
    // scroll does not bubble, so listen in the capture phase.
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
    };
  }, [enabled, recordMove]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onResize = () => {
      // Re-layout never counts as a move, before or after the first one.
      suppressUntil.current = performance.now() + 400;
      if (layoutRef.current === "pages") return;
      if (moved.current) {
        rememberView();
      } else {
        if (!reapplyLocator()) rememberView();
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [enabled, reapplyLocator, rememberView]);

  const navigateLocation = (
    action: Exclude<LocationAction, { kind: "move" }>,
  ) => {
    if (!location.current) return;
    const previous = location.current;
    const next = transitionLocation(previous, action);
    if (next === previous) return;
    location.current = next;
    if (
      action.kind === "begin" ||
      action.kind === "cancel" ||
      action.kind === "failure"
    )
      return;
    recovery.current = null;
    activeLocator.current = next.viewing;
    currentView.current = next.viewing;
    persist();
    if (action.kind === "return") moved.current = false;
    if (action.kind === "promote") {
      moved.current = true;
      queue.change(bookIdRef.current, next.resume);
    }
  };

  return {
    getLocation: () => location.current,
    navigateLocation,
    applyRestore,
    withoutCapture,
    syncLocator,
    rememberView,
    reapplyLocator,
    recordMove,
    noteArrival,
    markProgrammatic,
    flushDeparting: () => {
      if (
        moved.current &&
        location.current?.mode === "normal" &&
        location.current.pending === undefined &&
        location.current.resume.href === hrefRef.current
      ) {
        const locator = capture() ?? activeLocator.current;
        if (locator) {
          location.current = initialLocation(locator);
          persist();
          queue.change(bookIdRef.current, locator);
        }
      }
      queue.hidden();
    },
  };
}
