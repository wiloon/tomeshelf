import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useIdentity } from "./auth";
import type { BeginLocate } from "./extension-locate";
import type { HistorySource } from "./history-queue";
import {
  initialLocation,
  type LocationAction,
  type LocationState,
  type ReadingLocation,
  sameLocation,
  transitionLocation,
} from "./location-state";
import type { NavigationCompletion } from "./navigation-intent";
import { contentId } from "./navigator";
import type { Turn } from "./pages";
import {
  applyLocator,
  captureLocator,
  type Locator,
  type PagesRestore,
  precedesLocator,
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
  resumeFailed = false,
  restoredLocation = null,
  savedResume,
  compareToDocument,
  onSettled,
}: {
  bookId: string;
  href: string;
  layout: Layout;
  enabled: boolean;
  pagesRestore: () => PagesRestore | null;
  loadSettled: boolean;
  durableResume: Locator | null | undefined;
  resumeFailed?: boolean;
  restoredLocation?: ReadingLocation | null;
  savedResume?: Locator | null;
  compareToDocument?: (resume: string) => number | undefined;
  onSettled?: (locator: Locator, moved: boolean) => void;
}) {
  const queue = usePositionQueue();
  const { history } = queue;
  const settled = useRef(onSettled);
  settled.current = onSettled;
  const me = useIdentity();
  const user = useRef(me.data?.username);
  user.current = me.isSuccess ? me.data.username : undefined;
  const [initialView] = useState(takeReloadView);
  const recovery = useRef(initialView);
  const address = useRef(window.location.href);
  const arrived = useRef(false);
  const needsPersist = useRef(false);
  const location = useRef<LocationState | null>(null);
  const [temporary, setTemporary] = useState(false);
  const initialization = useRef({
    durableResume,
    resumeFailed,
    restoredLocation,
    savedResume,
    loadSettled,
    compareToDocument,
    identityFailed: me.isError,
  });
  initialization.current = {
    durableResume,
    resumeFailed,
    restoredLocation,
    savedResume,
    loadSettled,
    compareToDocument,
    identityFailed: me.isError,
  };
  // Keep the initial placement available while recovery or resume is pending.
  const earlyMove = useRef(false);
  const initialPlacement = useRef<NavigationKind | "temporary">("address");
  const arrivalScrollY = useRef(0);
  const canNavigate = useCallback(() => {
    const { durableResume, resumeFailed } = initialization.current;
    return (
      location.current !== null ||
      (recovery.current === null &&
        (durableResume !== undefined || resumeFailed))
    );
  }, []);
  const updateLocation = useCallback((next: LocationState) => {
    if (location.current?.mode !== next.mode)
      setTemporary(next.mode === "temporary");
    location.current = next;
  }, []);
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
  const pendingPageView = useRef<Locator | null>(null);
  const captureEpoch = useRef(0);
  const scrollHistory = useRef<{
    timer: number;
    start: Locator | null;
    record?: (locator: Locator, source: HistorySource) => void;
    notify: typeof onSettled;
    end: Locator;
  } | null>(null);
  const settleScroll = useCallback(() => {
    const gesture = scrollHistory.current;
    if (!gesture) return;
    window.clearTimeout(gesture.timer);
    scrollHistory.current = null;
    if (!gesture.start || !sameLocation(gesture.start, gesture.end)) {
      gesture.record?.(gesture.end, "scroll");
      if (currentView.current && sameLocation(currentView.current, gesture.end))
        gesture.notify?.(gesture.end, true);
    }
  }, []);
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

  const navigateLocation = useCallback(
    (action: LocationAction) => {
      const previous = location.current;
      if (!previous) {
        if (action.kind === "move") earlyMove.current = true;
        return;
      }
      const next = transitionLocation(previous, action);
      if (next === previous) return;
      updateLocation(next);
      if (
        action.kind === "begin" ||
        action.kind === "cancel" ||
        action.kind === "failure"
      )
        return;
      activeLocator.current = next.viewing;
      currentView.current = next.viewing;
      if (action.kind === "return") moved.current = false;
      const advancing = action.kind === "move" || action.kind === "promote";
      if (advancing) moved.current = true;
      persist();
      if (advancing && next.mode === "normal")
        queue.change(bookIdRef.current, next.resume);
    },
    [persist, queue, updateLocation],
  );

  const recordMove = useCallback(
    (
      direction?: Turn,
      ignoreRestoreNoOp = false,
      source?: HistorySource,
    ): (() => void) | undefined => {
      if (
        restoring.current ||
        location.current?.pending !== undefined ||
        address.current !== window.location.href
      )
        return;
      const locator = capture();
      if (!locator) return;
      if (
        ignoreRestoreNoOp &&
        !moved.current &&
        activeLocator.current &&
        sameLocation(activeLocator.current, locator)
      )
        return;
      const previous = pendingPageView.current ?? currentView.current;
      if (source && location.current) {
        const gesture = scrollHistory.current;
        const writer = history.writer(bookIdRef.current);
        if (source === "scroll" && layoutRef.current === "scroll") {
          if (gesture) {
            window.clearTimeout(gesture.timer);
            gesture.end = locator;
            gesture.timer = window.setTimeout(settleScroll, 150);
          } else if (
            (writer || settled.current) &&
            (!previous || !sameLocation(previous, locator))
          ) {
            scrollHistory.current = {
              timer: window.setTimeout(settleScroll, 150),
              start: previous,
              record: writer,
              notify: settled.current,
              end: locator,
            };
          }
        } else if (!previous || !sameLocation(previous, locator)) {
          settleScroll();
          writer?.(locator, source);
          settled.current?.(locator, true);
        } else if (source === "page-turn") {
          settled.current?.(locator, true);
        }
      }
      if (source && source !== "click" && layoutRef.current === "pages") {
        // Take history at settlement. Resume keeps the controller's deferred save.
        pendingPageView.current = locator;
        const epoch = captureEpoch.current;
        return () => {
          if (pendingPageView.current === locator)
            pendingPageView.current = null;
          if (captureEpoch.current === epoch) recordMove(direction);
        };
      }
      navigateLocation({
        kind: "move",
        locator,
        temporary: direction === "previous",
      });
    },
    [capture, history, navigateLocation, settleScroll],
  );

  const captureViewing = useCallback(() => {
    if (
      restoring.current ||
      location.current?.pending !== undefined ||
      address.current !== window.location.href
    )
      return null;
    return capture();
  }, [capture]);

  const captureJump = useCallback(
    (onDistinct?: (locator: Locator) => void) => {
      const writer = history.writer(bookIdRef.current);
      if (!writer && !onDistinct) return;
      const departure =
        address.current === window.location.href
          ? capture()
          : currentView.current;
      if (!departure) return;
      return (arrival: Locator) => {
        if (sameLocation(departure, arrival)) return;
        writer?.(departure, "jump-departure");
        writer?.(arrival, "jump-arrival");
        onDistinct?.(arrival);
      };
    },
    [capture, history],
  );

  const getLocation = useCallback(() => location.current, []);
  const getDeparture = useCallback(
    () => ({ address: address.current, locator: currentView.current }),
    [],
  );

  // Applies a restored Locator. Does not count as the reader moving.
  const applyRestore = useCallback(
    (content: HTMLElement, locator: Locator) => {
      restoring.current = true;
      const placement = applyLocator(
        content,
        locator,
        layoutRef.current,
        pagesRestoreRef.current() ?? undefined,
      );
      markProgrammatic();
      restoring.current = false;
      if (placement === "restored") {
        moved.current = false;
        activeLocator.current = locator;
      }
      return placement;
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

  const beginLocate = useCallback<BeginLocate>(
    (article, token) => {
      if (
        address.current !== window.location.href ||
        pendingPageView.current ||
        location.current?.pending !== undefined
      )
        return;
      const departure = location.current;
      if (!departure) return;
      const scrollY = window.scrollY;
      const layout = layoutRef.current;
      const recordJump = captureJump();
      settleScroll();
      captureEpoch.current++;
      navigateLocation({ kind: "begin", token });
      return (outcome) => {
        if (location.current?.pending !== token) return;
        if (outcome === "success") {
          const locator = capture();
          if (locator && !sameLocation(departure.viewing, locator)) {
            markProgrammatic();
            navigateLocation({ kind: "success", token, locator });
            recordJump?.(locator);
            settled.current?.(locator, true);
            return;
          }
        } else if (outcome === "cancel") {
          if (layout === "pages") applyRestore(article, departure.viewing);
          else
            withoutCapture(() =>
              window.scrollTo({ top: scrollY, behavior: "instant" }),
            );
        }
        markProgrammatic();
        navigateLocation({ kind: "cancel", token });
      };
    },
    [
      applyRestore,
      capture,
      captureJump,
      markProgrammatic,
      navigateLocation,
      settleScroll,
      withoutCapture,
    ],
  );

  const rememberView = useCallback(() => {
    if (location.current?.pending !== undefined) return null;
    const locator = capture();
    if (
      locator &&
      arrived.current &&
      !earlyMove.current &&
      address.current === window.location.href
    ) {
      pendingPageView.current = null;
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
    if (location.current?.pending !== undefined) return false;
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

  const flushDeparting = useCallback(() => {
    settleScroll();
    queue.depart();
  }, [queue, settleScroll]);
  useLayoutEffect(() => flushDeparting, [flushDeparting]);
  useEffect(() => {
    window.addEventListener("popstate", flushDeparting, true);
    return () => window.removeEventListener("popstate", flushDeparting, true);
  }, [flushDeparting]);

  const initialize = useCallback(() => {
    const options = initialization.current;
    const content = contentEl();
    const viewing = currentView.current;
    if (
      location.current ||
      address.current !== window.location.href ||
      (!options.loadSettled &&
        (recovery.current !== null || options.durableResume != null)) ||
      !content ||
      !viewing ||
      viewing.href !== hrefRef.current
    )
      return;

    if (recovery.current && !user.current && !options.identityFailed) return;
    const recovered =
      options.restoredLocation ??
      (user.current
        ? recoveryLocation(
            recovery.current,
            user.current,
            address.current,
            viewing.href,
          )
        : null);
    recovery.current = null;
    if (!recovered && options.durableResume === undefined) return;

    const resume = options.durableResume ?? viewing;
    const order = options.compareToDocument?.(resume.href);
    const addressed = initialPlacement.current === "address";
    let earlier = addressed && order !== undefined && order < 0;
    const compareText =
      !recovered && addressed && order === 0 && options.durableResume;
    if (compareText) {
      withoutCapture(() => {
        earlier = precedesLocator(
          content,
          viewing,
          resume,
          layoutRef.current,
          pagesRestoreRef.current() ?? undefined,
        );
      });
    }
    updateLocation(
      recovered ?? {
        ...initialLocation(viewing, resume),
        mode:
          earlier || initialPlacement.current === "temporary"
            ? "temporary"
            : "normal",
      },
    );
    if (
      recovered ||
      (layoutRef.current === "pages" && (earlyMove.current || compareText))
    ) {
      applyRestore(content, recovered?.viewing ?? viewing);
    } else if (earlyMove.current) {
      withoutCapture(() => window.scrollTo(0, arrivalScrollY.current));
    }
    earlyMove.current = false;
    const placed = rememberView() ?? viewing;
    settled.current?.(placed, false);
  }, [applyRestore, rememberView, updateLocation, withoutCapture]);

  const noteArrival = useCallback(
    (
      kind: NavigationKind,
      completion?: NavigationCompletion,
      onPlaced?: (locator: Locator) => void,
    ) => {
      const changedAddress = address.current !== window.location.href;
      if (changedAddress) earlyMove.current = false;
      address.current = window.location.href;
      arrived.current = true;
      if (completion?.source === "return") {
        navigateLocation({ kind: "return" });
        const locator = rememberView();
        if (locator) settled.current?.(locator, true);
        return;
      }
      if (kind !== "move" && !completion) {
        moved.current = false;
        if (kind === "address" && changedAddress) activeLocator.current = null;
        initialPlacement.current = kind;
        arrivalScrollY.current = window.scrollY;
        rememberView();
        initialize();
        return;
      }
      const locator = capture();
      if (!locator) return;
      const jump = completion !== undefined && completion.source !== "turn";
      const temporary = jump || completion?.direction === "previous";
      const previous = location.current;
      if (
        completion?.source === "history" ||
        completion?.source === "bookmark"
      ) {
        if (!previous && completion.source === "history") {
          const { durableResume: fetchedResume, savedResume: priorResume } =
            initialization.current;
          const protectedResume = priorResume ?? fetchedResume ?? null;
          updateLocation(
            protectedResume
              ? { viewing: locator, resume: protectedResume, mode: "temporary" }
              : initialLocation(locator),
          );
          activeLocator.current = locator;
          currentView.current = locator;
          moved.current = false;
          persist();
          onPlaced?.(locator);
          return;
        }
        navigateLocation({ kind: "move", locator, temporary: true });
        onPlaced?.(locator);
        return;
      }
      onPlaced?.(locator);
      settled.current?.(locator, true);
      if (
        completion?.source === "turn" &&
        (!previous || !sameLocation(previous.viewing, locator))
      )
        history.writer(bookIdRef.current)?.(locator, "page-turn");
      if (!previous) {
        initialPlacement.current = temporary ? "temporary" : "move";
        currentView.current = locator;
        initialize();
        if (temporary) return;
      } else if (
        jump &&
        completion.source !== "excerpt" &&
        sameLocation(previous.viewing, locator)
      ) {
        return;
      }
      navigateLocation({ kind: "move", locator, temporary });
    },
    [
      capture,
      history,
      initialize,
      navigateLocation,
      persist,
      rememberView,
      updateLocation,
    ],
  );

  useLayoutEffect(() => {
    initialize();
    if (needsPersist.current && user.current && recovery.current === null)
      persist();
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
        return;
      }
      ignoreScrollY.current = null;
      if (layoutRef.current === "pages") {
        return;
      }
      recordMove(undefined, true, "scroll");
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

  return {
    canNavigate,
    temporary,
    getDeparture,
    getLocation,
    navigateLocation,
    applyRestore,
    withoutCapture,
    syncLocator,
    rememberView,
    reapplyLocator,
    recordMove,
    captureJump,
    captureViewing,
    beginLocate,
    noteArrival,
    markProgrammatic,
    flushDeparting,
  };
}
