import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { keepingAnchor } from "./anchor";
import { useIdentity } from "./auth";
import { manifestQuery } from "./book-queries";
import { attachReaderExtensions } from "./extension-bridge";
import type { BeginLocate } from "./extension-locate";
import {
  bookmarkAccount,
  currentExcerptAccount,
  excerptAccount,
  historyAccount,
} from "./identity-api";
import {
  cancelNavigationLoad,
  clearTraversalIntent,
  type ExcerptTarget,
  finishNavigationArrival,
  isCurrentNavigationAddress,
  isLatestNavigation,
  type LocatorMove,
  type NavigationCancelReason,
  type NavigationCompletion,
  type NavigationPlacement,
  navigationDocumentPath,
  pendingNavigationAt,
  pendingNavigationExcerpt,
  pendingNavigationHistory,
  pendingNavigationLocator,
  pendingNavigationToken,
  reportResolvedTurn,
  setNavigationIntent,
  takeNavigationIntent,
} from "./navigation-intent";
import {
  bookTitle,
  contentId,
  documentLabel,
  type DocumentPlace,
  fetchDocument,
  type Link as ManifestLink,
  markReadingPage,
  NotFoundError,
  renderDocument,
  sameHref,
  tocEntryURL,
} from "./navigator";
import {
  type DocumentText,
  type PageEstimate,
  PageNumbers,
} from "./page-numbers";
import type { Turn } from "./pages";
import {
  attachPagesController,
  inReadingArea,
  type PagesController,
  type PagesMove,
} from "./pages-controller";
import {
  clearHistoryReturn,
  consumeHistoryReturn,
  type HistoryReturnState,
  hasHistoryReturn,
  peekHistoryReturn,
  saveHistoryReturn,
  takePendingRestore,
} from "./pending-restore";
import {
  firstVisibleRangeCharacter,
  type Locator,
  type LocatorPlacement,
  type PagesRestore,
  resolveExactBlockRange,
} from "./position";
import { fetchPosition } from "./position-api";
import { ReaderBookmarks } from "./reader-bookmarks";
import { ReaderExcerpts } from "./reader-excerpts";
import { ReaderHistory, useReaderHistory } from "./reader-history";
import {
  applyToPage,
  changesLayout,
  clearFromPage,
  type Layout,
  type ReadingSettings,
  SettingsPanel,
  useReadingSettings,
} from "./settings";
import {
  type NavigationKind,
  useReadingPosition,
} from "./use-reading-position";

const excerptHighlight = "tomeshelf-excerpt";

const route = getRouteApi("/books/$id/read/$n");

function Problem({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2">
      <p role="alert" className="text-red-700">
        {text}
      </p>
      <Link to="/" className="underline">
        Back to My Bookshelf
      </Link>
    </div>
  );
}

// A plain left click, which the app may take over; any other click keeps the
// browser's own behaviour, such as opening a new tab.
function isUnmodifiedClick(event: MouseEvent | ReactMouseEvent): boolean {
  return !(
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

function readingNFromLocation(href = window.location.href): number | null {
  let path = href;
  try {
    path = new URL(href, window.location.href).pathname;
  } catch {
    // A non-URL still gets the trailing /read/n test below.
  }
  const match = path.match(/\/read\/(\d+)\/?$/);
  return match ? Number(match[1]) : null;
}

function isPlainClick(event: MouseEvent | ReactMouseEvent): boolean {
  return isUnmodifiedClick(event) && !event.defaultPrevented;
}

function decodeFragment(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// Book targets live in the article. An id on the reader chrome, or the
// article's own id, is not one.
function fragmentInArticle(article: HTMLElement, id: string): Element | null {
  if (id === "") return null;
  return article.querySelector(`#${CSS.escape(id)}`);
}

function availableArticleWidth(article: HTMLElement): number {
  const host = article.parentElement;
  return host?.clientWidth ?? window.innerWidth;
}

// The document's text, rendered into the page's own DOM (ADR-0001). It
// starts at its top, at the URL's fragment, or at a restored Locator.
type SpreadPages = { page: number; pages: number; perSpread: number };

const pageNumbersHint =
  "Page numbers are estimates and change with window size and reading settings.";

// A reading-order link's text counts; a manifest without them counts 0.
function documentText(link: ManifestLink): DocumentText {
  const count = (key: string) => {
    const value = link.properties?.[key];
    return typeof value === "number" && value >= 0 ? value : 0;
  };
  return {
    characters: count("tomeshelf:characters"),
    pictures: count("tomeshelf:pictures"),
  };
}

function BookDocument({
  html,
  place,
  layout,
  pagesRef,
  restore,
  excerptArrival,
  historyArrival,
  returnRestore,
  applyRestore,
  withoutCapture,
  markProgrammatic,
  noteArrival,
  canNavigate,
  recoverDeparture,
  beginJump,
  beginLocate,
  locateRef,
  onMove,
  rememberView,
  onEdges,
  onSpread,
  onExhausted,
}: {
  html: string;
  place: DocumentPlace;
  layout: Layout;
  pagesRef: RefObject<PagesController | null>;
  restore: Locator | null;
  excerptArrival?: { token: number; target: ExcerptTarget };
  historyArrival?: { token: number; locator: Locator };
  returnRestore?: boolean;
  applyRestore: (content: HTMLElement, locator: Locator) => LocatorPlacement;
  withoutCapture: (fn: () => void) => void;
  markProgrammatic: () => void;
  noteArrival: (
    kind: NavigationKind,
    completion?: NavigationCompletion,
    onPlaced?: (locator: Locator) => void,
  ) => void;
  canNavigate: () => boolean;
  recoverDeparture: (token: number) => void;
  beginJump: (href: string, source: "link" | "contents") => void;
  beginLocate: BeginLocate;
  locateRef: RefObject<ReturnType<typeof attachReaderExtensions> | null>;
  onMove: (move: PagesMove) => () => void;
  rememberView: () => void;
  onEdges: (edges: { start: boolean; end: boolean }) => void;
  // The shown spread's pages, after every move and re-layout; relaidOut
  // says the layout changed (ADR-0010 Page numbers).
  onSpread: (spread: SpreadPages | null, relaidOut: boolean) => void;
  onExhausted: (direction: Turn) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const { hash, state } = useLocation();
  const { history } = useRouter();
  const queryClient = useQueryClient();
  const { bookId, readingOrder, n } = place;
  const { settings } = useReadingSettings();
  const textWidthRem = useRef(settings.width);
  textWidthRem.current = settings.width;
  const spreadPreference = useRef(settings.spread);
  spreadPreference.current = settings.spread;
  const wheelTurnsPages = useRef(settings.wheelTurnsPages);
  wheelTurnsPages.current = settings.wheelTurnsPages;
  const repeatedLines = useRef(settings.repeatedLines);
  repeatedLines.current = settings.repeatedLines;
  const onExhaustedRef = useRef(onExhausted);
  onExhaustedRef.current = onExhausted;
  const onEdgesRef = useRef(onEdges);
  onEdgesRef.current = onEdges;
  const onSpreadRef = useRef(onSpread);
  onSpreadRef.current = onSpread;
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  // The committed render still owns placement when Strict Mode replays the
  // effect after the intent has been settled. Clearing the intent on a later
  // render must not itself trigger a new layout.
  const excerptForPlacement = useEffectEvent((token: number | null) => {
    if (
      excerptArrival &&
      (token === excerptArrival.token ||
        (token === null && isLatestNavigation(excerptArrival.token)))
    )
      return excerptArrival.target;
  });
  const reportArrival = useEffectEvent(noteArrival);
  const historyForPlacement = useEffectEvent((token: number | null) => {
    if (
      historyArrival &&
      (token === historyArrival.token ||
        (token === null && isLatestNavigation(historyArrival.token)))
    )
      return historyArrival.locator;
  });
  const returnRestoreRef = useRef(returnRestore);
  returnRestoreRef.current = returnRestore;

  useLayoutEffect(() => markReadingPage(bookId), [bookId]);

  useLayoutEffect(() => {
    const article = ref.current;
    if (!article) {
      return;
    }
    onSpreadRef.current(null, layout !== "pages");
    renderDocument(article, html, { bookId, readingOrder, n });

    // The router may update the URL before this document's route params; only
    // consume a move intent when the address already names this document.
    // The router can render a hash-only push before the browser URL updates.
    history.flush();
    const path = navigationDocumentPath(window.location.href);
    const fragmentId = decodeFragment(hash);
    const atThisAddress =
      path.replace(/\/$/, "") ===
        navigationDocumentPath(
          `/books/${encodeURIComponent(bookId)}/read/${n}`,
        ) &&
      state.__TSR_key === window.history.state?.__TSR_key &&
      fragmentId === decodeFragment(window.location.hash);
    if (atThisAddress && returnRestoreRef.current) {
      clearTraversalIntent(path);
    }
    const navigationToken = atThisAddress ? pendingNavigationToken(path) : null;
    const historyLocator = atThisAddress
      ? historyForPlacement(navigationToken)
      : undefined;
    const returning =
      navigationToken !== null
        ? pendingNavigationLocator(navigationToken)
        : historyLocator;
    const pending =
      returning ?? (navigationToken === null ? restoreRef.current : null);
    const excerpt = atThisAddress
      ? excerptForPlacement(navigationToken)
      : undefined;
    const intent = atThisAddress ? takeNavigationIntent() : "address";
    let kind = pending || excerpt ? "restore" : intent;
    const arrive = navigationToken !== null ? pendingNavigationAt(path) : null;
    const fragmentTarget = fragmentId
      ? fragmentInArticle(article, fragmentId)
      : null;
    // Restore and re-layout do not settle a navigation. A token from an older
    // intent is ignored because pendingNavigationToken only returns the current one.
    const settle = (placed: NavigationPlacement["placed"]) => {
      if (!atThisAddress) return;
      if (navigationToken !== null) {
        const outcome = finishNavigationArrival(
          navigationToken,
          {
            path,
            fragment: fragmentId || null,
            fragmentFound: fragmentTarget !== null,
            placed,
          },
          (completion, onPlaced) => reportArrival(kind, completion, onPlaced),
        );
        if (outcome === "cancel") recoverDeparture(navigationToken);
      } else if (!excerpt && !historyLocator) {
        reportArrival(kind);
      }
    };

    const restoreLocation = (): "locator" | "unresolved" => {
      if (pending && applyRestore(article, pending) === "restored")
        return "locator";
      kind = "address";
      return "unresolved";
    };
    let highlightFrame = 0;
    let excerptPlaced = false;
    let excerptDismissed = false;
    const paintExcerpt = () => {
      cancelAnimationFrame(highlightFrame);
      if (excerptDismissed) return;
      highlightFrame = requestAnimationFrame(() => {
        if (
          excerptDismissed ||
          !excerpt ||
          currentExcerptAccount(queryClient) !== excerpt.account
        )
          return;
        const range = resolveExactBlockRange(
          article,
          excerpt.range,
          excerpt.text,
        );
        if (range)
          globalThis.CSS?.highlights?.set(
            excerptHighlight,
            new Highlight(range),
          );
      });
    };
    const dismissExcerpt = (event: MouseEvent) => {
      if (
        !excerptPlaced ||
        excerptDismissed ||
        event.button !== 0 ||
        event.detail === 0 ||
        !inReadingArea(article, event.target)
      )
        return;
      excerptDismissed = true;
      clearExcerpt();
    };
    const clearExcerpt = () => {
      cancelAnimationFrame(highlightFrame);
      document.removeEventListener("click", dismissExcerpt, true);
      if (excerptPlaced) globalThis.CSS?.highlights?.delete(excerptHighlight);
    };
    const placeExcerpt = (
      controller: PagesController | null,
    ): "locator" | "unresolved" => {
      if (!excerpt || currentExcerptAccount(queryClient) !== excerpt.account)
        return "unresolved";
      const range = resolveExactBlockRange(
        article,
        excerpt.range,
        excerpt.text,
      );
      const first = range && firstVisibleRangeCharacter(range);
      if (!first) return "unresolved";
      if (controller) {
        if (!controller.showCharacter(first.node, first.offset))
          return "unresolved";
        controller.settle();
      } else {
        const top = window.scrollY + first.rect.top;
        window.scrollTo({ top, behavior: "instant" });
      }
      excerptPlaced = true;
      document.addEventListener("click", dismissExcerpt, true);
      paintExcerpt();
      return "locator";
    };
    const exposeExtensions = (controller: PagesController | null) => {
      if (!atThisAddress) return;
      const extensions = attachReaderExtensions(
        article,
        { bookId, readingOrder, n },
        controller,
        beginLocate,
        queryClient,
      );
      locateRef.current = extensions;
      return () => {
        extensions.dispose();
        locateRef.current = null;
      };
    };
    if (layout !== "pages") {
      if (excerpt) {
        let placed: NavigationPlacement["placed"] = "unresolved";
        withoutCapture(() => {
          placed = placeExcerpt(null);
        });
        settle(placed);
      } else if (pending) {
        settle(restoreLocation());
      } else {
        withoutCapture(() => {
          if (fragmentTarget) {
            fragmentTarget.scrollIntoView();
          } else {
            window.scrollTo(0, 0);
          }
        });
        settle(fragmentTarget ? "fragment" : "start");
      }
      const disposeExtensions = exposeExtensions(null);
      return () => {
        disposeExtensions?.();
        clearExcerpt();
      };
    }

    // Page numbers are read once a frame at most, after the spread settles.
    let active = true;
    let spreadFrame = 0;
    let relaidOut = false;
    const reportSpread = (relayout = false) => {
      if (!active) {
        return;
      }
      relaidOut ||= relayout;
      cancelAnimationFrame(spreadFrame);
      spreadFrame = requestAnimationFrame(() => {
        onSpreadRef.current(controller.spreadPages(), relaidOut);
        relaidOut = false;
      });
    };
    const updateEdges = () => {
      onEdgesRef.current({
        start: controller.atStart(),
        end: controller.atEnd(),
      });
      reportSpread();
    };
    const controller = attachPagesController({
      article,
      availableWidth: () => availableArticleWidth(article),
      textWidthRem: () => textWidthRem.current,
      spread: () => spreadPreference.current,
      wheelTurnsPages: () => wheelTurnsPages.current,
      repeatedLines: () => repeatedLines.current,
      onExhausted: (direction) => onExhaustedRef.current(direction),
      beforeTurn: () => locateRef.current?.end("discard"),
      onMove: (move) => {
        if (!active) return;
        if (move.source === "click") locateRef.current?.end("discard");
        const finish = onMoveRef.current(move);
        const report = () => {
          if (!active) return;
          finish();
          // An alignment can place the marker without moving scrollLeft.
          reportSpread();
        };
        if (move.source === "click") report();
        else queueMicrotask(report);
      },
      onRelayout: (bookWide) => {
        if (excerptPlaced && !excerptDismissed) paintExcerpt();
        onSpreadRef.current(null, bookWide);
        reportSpread(bookWide);
        updateEdges();
        rememberView();
      },
    });
    pagesRef.current = controller;

    let placed: NavigationPlacement["placed"] = "start";
    withoutCapture(() => {
      if (excerpt) {
        placed = placeExcerpt(controller);
      } else if (pending) {
        placed = restoreLocation();
      } else if (fragmentTarget) {
        controller.showElement(fragmentTarget);
        placed = "fragment";
      } else if (arrive === "end") {
        controller.showEnd();
        placed = "end";
      }
      markProgrammatic();
      updateEdges();
    });
    settle(placed);
    const disposeExtensions = exposeExtensions(controller);

    article.addEventListener("scroll", updateEdges, { passive: true });
    const onResize = () => controller.relayout();
    window.addEventListener("resize", onResize);
    // A late-loading face reflows the columns; keep the spread start
    // (ADR-0010 Re-layout).
    const onFontsLoaded = (event: FontFaceSetLoadEvent) => {
      const familyNames = getComputedStyle(article)
        .fontFamily.split(",")
        .map((family) => family.trim().replace(/["']/g, ""));
      // Settings previews also load faces, but only reading faces reflow the article.
      if (
        event.fontfaces.some((face) =>
          familyNames.includes(face.family.replace(/["']/g, "")),
        )
      ) {
        controller.relayout();
      }
    };
    document.fonts.addEventListener("loadingdone", onFontsLoaded);

    return () => {
      disposeExtensions?.();
      clearExcerpt();
      article.removeEventListener("scroll", updateEdges);
      window.removeEventListener("resize", onResize);
      document.fonts.removeEventListener("loadingdone", onFontsLoaded);
      active = false;
      cancelAnimationFrame(spreadFrame);
      controller.destroy();
      if (pagesRef.current === controller) {
        pagesRef.current = null;
      }
    };
  }, [
    html,
    bookId,
    readingOrder,
    n,
    hash,
    state.__TSR_key,
    history,
    layout,
    queryClient,
    pagesRef,
    locateRef,
    beginLocate,
    applyRestore,
    withoutCapture,
    markProgrammatic,
    recoverDeparture,
    rememberView,
  ]);

  // Links to other documents (or fragments) move within the app and count as
  // an explicit navigation arrival (ADR-0005). Capture phase runs before the
  // router claims the click, so the intent is recorded while the address is
  // still the departing document.
  useEffect(() => {
    const article = ref.current;
    if (!article) {
      return;
    }
    const onClick = (event: MouseEvent) => {
      if (!isUnmodifiedClick(event)) {
        return;
      }
      const link = (event.target as Element).closest("a");
      const href = link?.getAttribute("href");
      if (link?.target || !href) {
        return;
      }
      const target = new URL(href, window.location.href);
      if (
        target.pathname === window.location.pathname &&
        target.hash === window.location.hash
      ) {
        event.preventDefault();
        return;
      }
      const fragmentLink = href.startsWith("#");
      if (!fragmentLink && !href.startsWith("/books/")) {
        return;
      }
      if (!canNavigate()) {
        event.preventDefault();
        return;
      }
      beginJump(href, "link");
      if (!event.defaultPrevented) {
        event.preventDefault();
        // The router gives each push its own history key and places the
        // fragment through the reader's scroll or pages layout effect.
        void navigate({
          href: `${target.pathname}${target.search}${target.hash}`,
          hashScrollIntoView: false,
          resetScroll: false,
        });
      }
    };
    article.addEventListener("click", onClick, true);
    return () => article.removeEventListener("click", onClick, true);
  }, [navigate, beginJump, canNavigate]);

  return <article id={contentId} ref={ref} tabIndex={-1} />;
}

// The book's table of contents, in a panel over the page and outside the
// article. An entry whose href names no document in the reading order is
// plain text; its children stay usable.
function TableOfContents({
  open,
  onClose,
  onCurrentEntry,
  canNavigate,
  beginJump,
  bookId,
  readingOrder,
  toc,
}: {
  open: boolean;
  onClose: () => void;
  onCurrentEntry: () => void;
  canNavigate: () => boolean;
  beginJump: (href: string, source: "link" | "contents") => void;
  bookId: string;
  readingOrder: ManifestLink[];
  toc: ManifestLink[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) {
      dialog?.showModal();
    } else if (!open && dialog?.open) {
      dialog.close();
    }
  }, [open]);

  const choose = (event: ReactMouseEvent, href: string) => {
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    if (!canNavigate()) return;
    ref.current?.close();
    beginJump(href, "contents");
    if (isCurrentNavigationAddress(href)) {
      onCurrentEntry();
      return;
    }
    void navigate({ href, hashScrollIntoView: false, resetScroll: false });
  };

  const list = (entries: ManifestLink[], nested = false) => (
    <ol className={`flex flex-col gap-1 ${nested ? "mt-1 pl-4" : ""}`}>
      {entries.map((entry, i) => {
        const href = tocEntryURL(bookId, readingOrder, entry.href);
        const title = entry.title ?? entry.href;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries never move, and their hrefs may repeat.
          <li key={i}>
            {href ? (
              <a
                href={href}
                onClick={(event) => choose(event, href)}
                className="underline"
              >
                {title}
              </a>
            ) : (
              <span>{title}</span>
            )}
            {entry.children?.length ? list(entry.children, true) : null}
          </li>
        );
      })}
    </ol>
  );

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively.
    <dialog
      ref={ref}
      aria-label="Contents"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          event.currentTarget.close();
        }
      }}
      className="h-full max-h-full w-full max-w-sm overflow-y-auto bg-(--page-bg) text-(--page-fg) shadow-xl backdrop:bg-black/40"
    >
      <div className="flex min-h-full flex-col gap-4 p-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold">Contents</h2>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="underline"
          >
            Close
          </button>
        </div>
        <nav aria-label="Table of contents" className="break-words">
          {toc.length > 0 ? (
            list(toc)
          ) : (
            <p>This book has no table of contents.</p>
          )}
        </nav>
      </div>
    </dialog>
  );
}

// Applies the reading settings while the reader is open. A change that
// reflows the text keeps the place; a theme change does not scroll.
function useSettingsOnPage(
  settings: ReadingSettings,
  pagesRef: RefObject<PagesController | null>,
  withoutCapture: (fn: () => void) => void,
  syncLocator: () => void,
  reapplyLocator: () => boolean,
) {
  const applied = useRef<ReadingSettings | null>(null);
  const [ready, setReady] = useState(false);

  const { theme, themePreference } = settings;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (themePreference !== "system") {
      root.dataset.readingTheme = theme;
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.readingTheme = media.matches ? "dark" : "light";
    };
    media.addEventListener("change", apply);
    apply();
    return () => media.removeEventListener("change", apply);
  }, [theme, themePreference]);

  useLayoutEffect(() => {
    const previous = applied.current;
    applied.current = settings;
    if (settings.layout === "pages") {
      if (previous && previous.repeatedLines !== settings.repeatedLines) {
        // The turned spreads were chosen with the old count (ADR-0010).
        pagesRef.current?.forget();
      }
      if (pagesRef.current && previous && changesLayout(previous, settings)) {
        withoutCapture(() => {
          pagesRef.current?.relayout(() => applyToPage(settings));
        });
        if (previous.layout === settings.layout || !reapplyLocator()) {
          syncLocator();
        }
      } else {
        applyToPage(settings);
      }
    } else if (previous && changesLayout(previous, settings)) {
      withoutCapture(() => {
        keepingAnchor(document.getElementById(contentId), () =>
          applyToPage(settings),
        );
      });
      if (previous.layout === settings.layout || !reapplyLocator()) {
        syncLocator();
      }
    } else {
      applyToPage(settings);
    }
    setReady(true);
  }, [settings, pagesRef, withoutCapture, syncLocator, reapplyLocator]);

  useLayoutEffect(
    () => () => {
      applied.current = null;
      clearFromPage();
    },
    [],
  );
  return ready;
}

function ScrollOrderNav({
  id,
  n,
  length,
  onNavigate,
}: {
  id: string;
  n: number;
  length: number;
  onNavigate: (href: string) => boolean;
}) {
  return (
    <nav
      aria-label="Reading order"
      className="reading-column reading-order-scroll"
    >
      {n > 1 ? (
        <Link
          to="/books/$id/read/$n"
          params={{ id, n: String(n - 1) }}
          className="reading-order-control"
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            if (!onNavigate(event.currentTarget.href)) event.preventDefault();
          }}
        >
          Previous
        </Link>
      ) : (
        <button type="button" className="reading-order-control" disabled>
          Previous
        </button>
      )}
      {n < length ? (
        <Link
          to="/books/$id/read/$n"
          params={{ id, n: String(n + 1) }}
          className="reading-order-control"
          onClick={(event) => {
            if (!isPlainClick(event)) return;
            if (!onNavigate(event.currentTarget.href)) event.preventDefault();
          }}
        >
          Next
        </Link>
      ) : (
        <button type="button" className="reading-order-control" disabled>
          Next
        </button>
      )}
    </nav>
  );
}

function PagesOrderNav({
  n,
  length,
  edges,
  estimate,
  onTurn,
}: {
  n: number;
  length: number;
  edges: { start: boolean; end: boolean };
  estimate: PageEstimate | null;
  onTurn: (direction: Turn) => void;
}) {
  const canPrevious = !(edges.start && n <= 1);
  const canNext = !(edges.end && n >= length);
  return (
    <nav
      aria-label="Reading order"
      className="reading-column reading-order-pages"
    >
      <button
        type="button"
        onClick={() => onTurn("previous")}
        className="reading-order-control"
        disabled={!canPrevious}
      >
        Previous
      </button>
      <div className="reading-page-estimate">
        {estimate && (
          <>
            <span title={pageNumbersHint}>
              {estimate.first === estimate.last
                ? estimate.first
                : `${estimate.first}–${estimate.last}`}{" "}
              / {estimate.total}
            </span>
            <progress
              aria-label="Estimated reading progress"
              aria-description={pageNumbersHint}
              value={estimate.last}
              max={estimate.total}
            />
          </>
        )}
      </div>
      <button
        type="button"
        onClick={() => onTurn("next")}
        className="reading-order-control"
        disabled={!canNext}
      >
        Next
      </button>
    </nav>
  );
}

export function ReaderPage() {
  const { id } = route.useParams();
  return <BookReader key={id} />;
}

function documentQuery(bookId: string, href: string | undefined) {
  return queryOptions({
    queryKey: ["document", bookId, href],
    queryFn: () => fetchDocument(bookId, href ?? ""),
    enabled: href !== undefined,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function BookReader() {
  const me = useIdentity();
  const { history } = useRouter();
  const account = me.isSuccess ? excerptAccount(me.data) : undefined;
  useLayoutEffect(() => {
    if (account)
      return () => {
        globalThis.CSS?.highlights?.delete(excerptHighlight);
      };
  }, [account]);
  const routerHref = useLocation({ select: (location) => location.href });
  const { id, n: param } = route.useParams();
  const n = /^[1-9]\d*$/.test(param) ? Number(param) : 0;
  const navigate = useNavigate();
  const requestedPath = navigationDocumentPath(
    `/books/${encodeURIComponent(id)}/read/${n}`,
  );
  const requestedToken = pendingNavigationToken(requestedPath);
  const excerptTarget =
    requestedToken === null
      ? undefined
      : pendingNavigationExcerpt(requestedToken);
  const historyTarget =
    requestedToken === null
      ? undefined
      : pendingNavigationHistory(requestedToken);
  const historyLocator =
    historyTarget && requestedToken !== null
      ? pendingNavigationLocator(requestedToken)
      : undefined;
  const bookmarkOwner = me.isSuccess ? bookmarkAccount(me.data) : undefined;
  const historyOwner = me.isSuccess ? historyAccount(me.data) : undefined;
  const currentAddress = new URL(routerHref, window.location.href).href;
  const [pending] = useState(() => {
    const resume = takePendingRestore(id);
    return excerptTarget || historyTarget ? null : resume;
  });
  const [returnRestore, setReturnRestore] = useState<HistoryReturnState | null>(
    () => {
      if (excerptTarget || historyTarget || pending) return null;
      const saved = peekHistoryReturn(historyOwner, id);
      return saved && saved.address === currentAddress ? saved : null;
    },
  );
  const [returnRestorePending, setReturnRestorePending] = useState(() =>
    Boolean(returnRestore),
  );
  const waitingForReturnIdentity =
    !returnRestore &&
    !historyTarget &&
    !excerptTarget &&
    !pending &&
    me.isPending &&
    hasHistoryReturn(id, currentAddress);
  useLayoutEffect(() => {
    if (returnRestore || historyTarget || excerptTarget || pending) return;
    if (!historyOwner) return;
    const saved = peekHistoryReturn(historyOwner, id);
    if (saved && saved.address === currentAddress) {
      setReturnRestore(saved);
      setReturnRestorePending(true);
    }
  }, [
    currentAddress,
    excerptTarget,
    historyOwner,
    historyTarget,
    id,
    pending,
    returnRestore,
  ]);
  const locationHistory = useReaderHistory(id, historyOwner, returnRestore);
  const savedReturnForJump =
    historyTarget && !historyTarget.directEntry
      ? peekHistoryReturn(historyOwner, id)
      : null;
  const needsResumeLookup = Boolean(historyTarget && !savedReturnForJump);
  const [restore, setRestore] = useState<Locator | null>(
    () => pending?.locator ?? null,
  );
  const durablePosition = useQuery({
    queryKey: ["position", id],
    queryFn: () => fetchPosition(id),
    enabled: pending === null && !returnRestore && !savedReturnForJump,
    retry: false,
    ...(needsResumeLookup && {
      staleTime: 0,
      refetchOnMount: "always" as const,
    }),
  });
  const positionError = pending?.error ?? durablePosition.isError;
  const manifest = useQuery({ ...manifestQuery(id), enabled: n > 0 });
  const readingOrder = manifest.data?.readingOrder ?? [];
  const href = readingOrder[n - 1]?.href;
  const documentIndex = (target: string) =>
    readingOrder.findIndex((link) => sameHref(link.href, target));
  const doc = useQuery({
    ...documentQuery(id, href),
    ...((excerptTarget || historyTarget) && {
      staleTime: 0,
      refetchOnMount: "always" as const,
    }),
  });
  const excerptArrival =
    excerptTarget && requestedToken !== null
      ? { token: requestedToken, target: excerptTarget }
      : undefined;
  const historyArrival =
    historyTarget && historyLocator && requestedToken !== null
      ? { token: requestedToken, locator: historyLocator }
      : undefined;
  const excerptToken = excerptArrival?.token ?? null;
  const historyToken = historyArrival?.token ?? null;
  useLayoutEffect(
    () => () => {
      // Strict Mode replays this cleanup while the destination is still current.
      if (
        excerptToken !== null &&
        navigationDocumentPath(history.location.href) !== requestedPath
      )
        cancelNavigationLoad(requestedPath, excerptToken);
      if (
        historyToken !== null &&
        navigationDocumentPath(history.location.href) !== requestedPath
      )
        cancelNavigationLoad(requestedPath, historyToken);
    },
    [excerptToken, history, historyToken, requestedPath],
  );
  const [immersive, setImmersive] = useState(false);
  const immersiveButton = useRef<HTMLButtonElement>(null);
  const [contentsOpen, setContentsOpen] = useState(false);
  const [placementKey, setPlacementKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const pagesRef = useRef<PagesController | null>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [estimate, setEstimate] = useState<PageEstimate | null>(null);
  // One book's page numbers in this tab, kept across its documents.
  const pageNumbers = useMemo(
    () =>
      manifest.data
        ? new PageNumbers(manifest.data.readingOrder.map(documentText))
        : null,
    [manifest.data],
  );
  const { settings, load, loadSettled } = useReadingSettings();
  const measuredLayout = useRef<{
    settings: ReadingSettings;
    width: number;
    height: number;
  } | null>(null);
  const onSpread = (spread: SpreadPages | null, relaidOut: boolean) => {
    if (!pageNumbers) {
      return;
    }
    if (relaidOut) {
      pageNumbers.forget();
    }
    if (!spread) {
      setEstimate(null);
      return;
    }
    // A resize or settings change can happen while a document is loading,
    // when there is no controller to report a book-wide re-layout.
    const layout = {
      settings,
      width: window.innerWidth,
      height: window.innerHeight,
    };
    const previous = measuredLayout.current;
    if (
      previous &&
      (previous.width !== layout.width ||
        previous.height !== layout.height ||
        changesLayout(previous.settings, settings))
    ) {
      pageNumbers.forget();
    }
    measuredLayout.current = layout;
    pageNumbers.measure(n - 1, spread.pages);
    setEstimate(pageNumbers.estimate(n - 1, spread.page, spread.perSpread));
  };
  const pagesRestore = useCallback((): PagesRestore | null => {
    const controller = pagesRef.current;
    if (!controller) {
      return null;
    }
    return {
      progression: () => controller.progression(),
      progressionOf: (node, offset) => controller.progressionOf(node, offset),
      prepareProgression: () => controller.prepareProgression(),
      showCharacter: (node, offset) => controller.showCharacter(node, offset),
      showProgression: (progression) => controller.showProgression(progression),
      clicked: () => controller.clicked(),
      applyClicked: (node, offset) => controller.applyClicked(node, offset),
      spreadStartKey: () => controller.spreadStartKey(),
    };
  }, []);
  const {
    getDeparture,
    getLocation,
    navigateLocation,
    canNavigate,
    temporary,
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
  } = useReadingPosition({
    bookId: id,
    href: href ?? "",
    layout: settings.layout,
    enabled: Boolean(href),
    pagesRestore,
    loadSettled,
    durableResume: positionError
      ? undefined
      : pending
        ? pending.locator
        : durablePosition.isFetching
          ? undefined
          : durablePosition.data,
    resumeFailed: positionError,
    restoredLocation: returnRestore?.location ?? null,
    savedResume: savedReturnForJump?.location.resume ?? null,
    onSettled: historyOwner ? locationHistory.settled : undefined,
    compareToDocument: (resume) => {
      const target = documentIndex(resume);
      return target >= 0 ? n - 1 - target : undefined;
    },
  });
  const seedHistory = locationHistory.settled;
  useLayoutEffect(() => {
    const location = getLocation();
    if (location) seedHistory(location.viewing, false);
  }, [getLocation, seedHistory]);
  const locateRef = useRef<ReturnType<typeof attachReaderExtensions> | null>(
    null,
  );
  const flushNavigation = useCallback(() => {
    locateRef.current?.end("discard");
    flushDeparting();
  }, [flushDeparting]);
  const beginJump = useCallback(
    (href: string, source: "link" | "contents") => {
      flushNavigation();
      setNavigationIntent("move", href, {
        source,
        force: true,
        recordJump: captureJump(),
      });
    },
    [captureJump, flushNavigation],
  );
  const rollback = useRef<{
    address: string;
    locator: Locator;
    token: number;
  } | null>(null);
  const recoverDeparture = useCallback(
    (token: number) => {
      const { address, locator } = getDeparture();
      if (!locator) return;
      const failedAddress = window.location.href;
      queueMicrotask(() => {
        if (
          !isLatestNavigation(token) ||
          window.location.href !== failedAddress
        )
          return;
        rollback.current = { address, locator, token };
        const url = new URL(address);
        if (address === failedAddress) {
          setPlacementKey((key) => key + 1);
          return;
        }
        void navigate({
          href: url.pathname + url.search + url.hash,
          replace: true,
          hashScrollIntoView: false,
          resetScroll: false,
        });
      });
    },
    [getDeparture, navigate],
  );
  const { commitSelected } = locationHistory;
  const handleArrival = useCallback(
    (
      kind: NavigationKind,
      completion?: NavigationCompletion,
      onPlaced?: (locator: Locator) => void,
    ) => {
      if (completion?.source === "history" && historyTarget && !onPlaced) {
        noteArrival(kind, completion, (locator) => {
          commitSelected(historyTarget.writeOrder, locator);
          clearHistoryReturn();
        });
        return;
      }
      noteArrival(kind, completion, onPlaced);
    },
    [commitSelected, historyTarget, noteArrival],
  );
  const returnRestoreRef = useRef(returnRestore);
  returnRestoreRef.current = returnRestore;
  const applyRestoreOnce = useCallback(
    (content: HTMLElement, locator: Locator) => {
      const placement = applyRestore(content, locator);
      rollback.current = null;
      setRestore(null);
      const saved = returnRestoreRef.current;
      if (saved) {
        consumeHistoryReturn(saved.account, id, saved.address);
        setReturnRestorePending(false);
      }
      return placement;
    },
    [applyRestore, id],
  );
  const settingsReady = useSettingsOnPage(
    settings,
    pagesRef,
    withoutCapture,
    syncLocator,
    reapplyLocator,
  );
  useEffect(() => load(), [load]);
  // The failure belongs to this document and the intent that requested it.
  // isError can stay true across two cached failures, and the live URL can
  // already name a newer move. A failed manifest never mounts a document.
  const deniedExcerpt =
    excerptTarget &&
    (me.isError ||
      (me.isSuccess && account !== excerptTarget.account) ||
      positionError);
  const accountChangedHistory = Boolean(
    historyTarget && me.isSuccess && historyOwner !== historyTarget.account,
  );
  const deniedHistory =
    historyTarget &&
    (me.isError ||
      accountChangedHistory ||
      (needsResumeLookup && positionError));
  const failedToken =
    n > 0 &&
    (manifest.isError ||
      (doc.isError && !doc.isFetching) ||
      (manifest.isSuccess && !href) ||
      deniedExcerpt ||
      deniedHistory)
      ? requestedToken
      : null;
  const failedReason: NavigationCancelReason = accountChangedHistory
    ? "account-changed"
    : "failed-load";
  useEffect(() => {
    if (
      failedToken !== null &&
      requestedPath === navigationDocumentPath(window.location.href) &&
      cancelNavigationLoad(requestedPath, failedToken, failedReason)
    ) {
      // Losing the whole book also makes the departure unavailable.
      if (!manifest.isSuccess) return;
      recoverDeparture(failedToken);
    }
  }, [
    failedReason,
    failedToken,
    manifest.isSuccess,
    recoverDeparture,
    requestedPath,
  ]);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const [tooltipTrigger, setTooltipTrigger] =
    useState<HTMLButtonElement | null>(null);
  const tooltipTimer = useRef<number | undefined>(undefined);
  const tooltip = useRef<HTMLDivElement>(null);
  const dismissTooltip = useCallback(() => {
    window.clearTimeout(tooltipTimer.current);
    setTooltipTrigger(null);
  }, []);
  useEffect(() => () => window.clearTimeout(tooltipTimer.current), []);

  const canShowTooltip = (button: HTMLButtonElement) =>
    !contentsOpen &&
    !settingsOpen &&
    (button.classList.contains("immersive-toggle") ||
      window.matchMedia("(max-width: 1023px)").matches);

  const tooltipEvents = {
    onPointerEnter(event: ReactPointerEvent<HTMLButtonElement>) {
      const button = event.currentTarget;
      if (event.pointerType === "touch" || !canShowTooltip(button)) return;
      window.clearTimeout(tooltipTimer.current);
      tooltipTimer.current = window.setTimeout(
        () => setTooltipTrigger(button),
        400,
      );
    },
    onPointerLeave: dismissTooltip,
    onFocus(event: FocusEvent<HTMLButtonElement>) {
      const button = event.currentTarget;
      if (button.matches(":focus-visible") && canShowTooltip(button)) {
        window.clearTimeout(tooltipTimer.current);
        setTooltipTrigger(button);
      }
    },
    onBlur: dismissTooltip,
    onClickCapture: dismissTooltip,
  };

  useLayoutEffect(() => {
    if (!tooltipTrigger || !tooltip.current) return;
    const position = () => {
      const label = tooltip.current;
      if (!label) return;
      const trigger = tooltipTrigger.getBoundingClientRect();
      const width = label.getBoundingClientRect().width;
      const left = Math.max(
        4,
        Math.min(
          trigger.left + (trigger.width - width) / 2,
          document.documentElement.clientWidth - width - 4,
        ),
      );
      label.style.left = `${left}px`;
      label.style.top = `${trigger.bottom + 8}px`;
    };
    position();
    window.addEventListener("scroll", position);
    window.addEventListener("resize", dismissTooltip);
    return () => {
      window.removeEventListener("scroll", position);
      window.removeEventListener("resize", dismissTooltip);
    };
  }, [tooltipTrigger, dismissTooltip]);

  const toggleImmersive = useCallback(() => {
    const apply = () => {
      flushSync(() => {
        setImmersive(!immersive);
        setSettingsOpen(false);
      });
    };
    withoutCapture(() => {
      if (pagesRef.current) {
        pagesRef.current.relayout(apply);
      } else {
        pageNumbers?.forget();
        keepingAnchor(document.getElementById(contentId), apply);
      }
    });
    syncLocator();
    const button = immersiveButton.current;
    const box = button?.getBoundingClientRect();
    if (box && box.bottom > 0 && box.top < window.innerHeight) {
      button?.focus({ preventScroll: true });
    } else {
      document.getElementById(contentId)?.focus({ preventScroll: true });
    }
    dismissTooltip();
  }, [immersive, pageNumbers, withoutCapture, syncLocator, dismissTooltip]);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest("input, textarea, select")))
      ) {
        return;
      }
      if (tooltipTrigger) {
        event.preventDefault();
        dismissTooltip();
        return;
      }
      if (!immersive) return;
      event.preventDefault();
      toggleImmersive();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [immersive, toggleImmersive, tooltipTrigger, dismissTooltip]);

  const onExhausted = (direction: Turn) => {
    if (!canNavigate()) return;
    if (direction === "next" && n < readingOrder.length) {
      flushNavigation();
      setNavigationIntent(
        "move",
        `/books/${encodeURIComponent(id)}/read/${n + 1}`,
        { source: "turn", direction: "next", at: "start" },
      );
      void navigate({
        to: "/books/$id/read/$n",
        params: { id, n: String(n + 1) },
      });
    } else if (direction === "previous" && n > 1) {
      flushNavigation();
      setNavigationIntent(
        "move",
        `/books/${encodeURIComponent(id)}/read/${n - 1}`,
        { source: "turn", direction: "previous", at: "end" },
      );
      void navigate({
        to: "/books/$id/read/$n",
        params: { id, n: String(n - 1) },
      });
    }
  };

  const followJump = (target: string) => {
    if (isCurrentNavigationAddress(target)) {
      setPlacementKey((key) => key + 1);
    } else {
      void navigate({
        href: target,
        hashScrollIntoView: false,
        resetScroll: false,
      });
    }
  };

  const locatorMove = useRef<{ target: string; token: number } | null>(null);
  useLayoutEffect(
    () => () => {
      const move = locatorMove.current;
      if (move) cancelNavigationLoad(move.target, move.token);
    },
    [],
  );
  const goToLocator = (
    locator: Locator,
    source: "history" | "bookmark",
    placement: LocatorMove,
  ) => {
    const index = documentIndex(locator.href);
    if (
      index < 0 ||
      !document.getElementById(contentId) ||
      getDeparture().address !== window.location.href ||
      !getLocation() ||
      !canNavigate() ||
      !placement.valid()
    )
      return false;
    locateRef.current?.end("discard");
    if (source === "bookmark") syncLocator();
    const target = `/books/${encodeURIComponent(id)}/read/${index + 1}`;
    const token = setNavigationIntent("move", target, {
      source,
      force: true,
      locator,
      locatorPlacement: placement,
      recordJump:
        source === "bookmark"
          ? captureJump((arrival) => locationHistory.settled(arrival, true))
          : undefined,
    });
    if (token !== null) locatorMove.current = { target, token };
    followJump(target);
    return true;
  };

  const returnToResume = () => {
    const location = getLocation();
    if (location?.mode !== "temporary") return;
    const index = documentIndex(location.resume.href);
    if (index < 0) return;
    const target = `/books/${encodeURIComponent(id)}/read/${index + 1}`;
    flushNavigation();
    setNavigationIntent("move", target, {
      source: "return",
      force: true,
      locator: location.resume,
    });
    followJump(target);
  };

  const turn = (direction: Turn) => {
    pagesRef.current?.turn(direction);
  };

  const notFound = (
    <Problem text="This book or document was not found in your library." />
  );
  if (n === 0 || manifest.error instanceof NotFoundError) {
    return notFound;
  }
  if (manifest.isError) {
    return <Problem text="This book could not be loaded. Please try again." />;
  }
  if (!manifest.data) {
    return <p role="status">Loading…</p>;
  }
  if (href === undefined) {
    return notFound;
  }

  const pages = settings.layout === "pages";
  const recovery = rollback.current;
  const requestedRestore =
    recovery?.address === currentAddress && isLatestNavigation(recovery.token)
      ? recovery.locator
      : ((returnRestorePending ? returnRestore?.location.viewing : null) ??
        restore);
  const restoreToApply =
    requestedRestore && sameHref(requestedRestore.href, href ?? "")
      ? requestedRestore
      : null;
  // A resume restore waits for settings to settle so a saved scroll layout is
  // not painted as pages first (ADR-0005). Ordinary opens do not wait.
  const waitingForRestore =
    (Boolean(restoreToApply) && !loadSettled) || waitingForReturnIdentity;
  // The source jump initializes temporary navigation from the durable resume.
  // Mounting the article sooner would consume the intent in the wrong layout.
  const waitingForExcerpt =
    excerptTarget &&
    (!loadSettled ||
      !durablePosition.isSuccess ||
      durablePosition.fetchStatus !== "idle" ||
      !doc.isSuccess ||
      doc.fetchStatus !== "idle" ||
      account !== excerptTarget.account);
  const waitingForHistory =
    historyTarget &&
    (!loadSettled ||
      !doc.isSuccess ||
      doc.fetchStatus !== "idle" ||
      historyOwner !== historyTarget.account ||
      (needsResumeLookup &&
        (!durablePosition.isSuccess ||
          durablePosition.fetchStatus !== "idle")));
  const showDocument =
    settingsReady &&
    doc.data !== undefined &&
    !waitingForRestore &&
    !waitingForExcerpt &&
    !waitingForHistory;

  const title = bookTitle(manifest.data);

  const excerpts = account && (
    <ReaderExcerpts
      key={account}
      bookId={id}
      account={account}
      address={routerHref}
      href={showDocument ? href : undefined}
      onLeave={(event) => {
        if (isPlainClick(event)) flushNavigation();
      }}
    />
  );

  const historyLink = historyOwner && (
    <Link
      to="/books/$id/history"
      params={{ id }}
      className="reading-toolbar-control reading-history-link"
      aria-label="Location history"
      title="Location history"
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        flushNavigation();
        const currentLocation = getLocation();
        if (currentLocation) {
          saveHistoryReturn({
            account: historyOwner,
            bookId: id,
            address: window.location.href,
            location: currentLocation,
            path: locationHistory.snapshot(),
          });
        }
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M3 12a9 9 0 1 1 2 6M3 5v7h7m2-5v5l3 2" />
      </svg>
    </Link>
  );

  const locationControls = document.getElementById("reader-location-controls");
  const labelForDocument = (target: string) =>
    documentLabel(readingOrder, target);

  const positionActions = (
    <div className="reading-position-actions">
      <span role="status">Temporary navigation</span>
      <button type="button" onClick={returnToResume}>
        Return to reading position
      </button>
      <button
        type="button"
        onClick={() => {
          if (showDocument && getDeparture().address === window.location.href) {
            locateRef.current?.end("cancel");
            navigateLocation({ kind: "promote" });
          }
        }}
      >
        Continue reading here
      </button>
    </div>
  );

  return (
    <div
      data-reading-mode={temporary ? "temporary" : "normal"}
      className={`${pages ? "reading-pages" : "flex flex-col gap-2"} ${immersive ? "reading-immersive" : ""}`}
    >
      {locationControls &&
        createPortal(
          <>
            {historyOwner && (
              <ReaderHistory
                key={historyOwner}
                history={locationHistory}
                go={(point) =>
                  goToLocator(
                    point.locator,
                    "history",
                    locationHistory.placement(point, false),
                  )
                }
              />
            )}
            {bookmarkOwner && (
              <ReaderBookmarks
                key={bookmarkOwner}
                bookId={id}
                account={bookmarkOwner}
                label={labelForDocument}
                capture={() => (showDocument ? captureViewing() : null)}
                go={(locator, valid) =>
                  goToLocator(locator, "bookmark", { valid })
                }
              />
            )}
          </>,
          locationControls,
        )}
      <div className="reading-chrome flex flex-col gap-1">
        <div className="reading-toolbar">
          <div className="reading-toolbar-start flex items-center">
            <Link
              to="/"
              className="reading-toolbar-control"
              aria-label="My Bookshelf"
              onClick={() => {
                flushNavigation();
                clearHistoryReturn();
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m9 6-6 6 6 6M3 12h18" />
              </svg>
              <span>
                <span className="reading-wide-label">My </span>Bookshelf
              </span>
            </Link>
            {pages && excerpts}
            {pages && historyLink}
          </div>
          <h2
            className="reading-title truncate text-center text-base font-semibold"
            title={title}
          >
            {title}
          </h2>
          <div className="reading-toolbar-actions flex justify-end gap-1">
            <button
              type="button"
              onClick={() => setContentsOpen(true)}
              {...tooltipEvents}
              aria-label="Contents"
              className="reading-toolbar-control"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
              </svg>
              <span>Contents</span>
            </button>
            <button
              ref={settingsButton}
              type="button"
              aria-expanded={settingsOpen}
              aria-controls={settingsOpen ? "reading-settings" : undefined}
              onClick={() => setSettingsOpen(!settingsOpen)}
              {...tooltipEvents}
              aria-label="Settings"
              className="reading-toolbar-control"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 6h5m4 0h7M4 12h9m4 0h3M4 18h2m4 0h10M9 3v6m8 0v6M6 15v6" />
              </svg>
              <span>Settings</span>
            </button>
            <button
              ref={immersiveButton}
              type="button"
              onClick={toggleImmersive}
              {...tooltipEvents}
              aria-label={immersive ? "Exit immersive mode" : "Immersive mode"}
              className="reading-toolbar-control immersive-toggle"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path
                  d={
                    immersive
                      ? "M3 9h6V3m12 6h-6V3M3 15h6v6m12-6h-6v6"
                      : "M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"
                  }
                />
              </svg>
            </button>
            {tooltipTrigger && !settingsOpen && !contentsOpen && (
              <div
                ref={tooltip}
                role="tooltip"
                className="reading-toolbar-tooltip"
              >
                {tooltipTrigger.getAttribute("aria-label")}
              </div>
            )}
          </div>
        </div>
        {settingsOpen && (
          <SettingsPanel
            id="reading-settings"
            trigger={settingsButton}
            onDismiss={closeSettings}
          />
        )}
      </div>
      {positionError && (
        <p role="alert" className="text-red-700">
          The reading position could not be loaded.
        </p>
      )}
      {doc.isError && (
        <Problem text="This document could not be loaded. Please try again." />
      )}
      {(doc.isPending || waitingForExcerpt || waitingForHistory) && (
        <p role="status">Loading…</p>
      )}
      {showDocument && (
        <BookDocument
          key={placementKey}
          html={doc.data}
          place={{ bookId: id, readingOrder: manifest.data.readingOrder, n }}
          layout={settings.layout}
          pagesRef={pagesRef}
          restore={restoreToApply}
          excerptArrival={excerptArrival}
          historyArrival={historyArrival}
          returnRestore={returnRestorePending}
          applyRestore={applyRestoreOnce}
          withoutCapture={withoutCapture}
          markProgrammatic={markProgrammatic}
          noteArrival={handleArrival}
          canNavigate={canNavigate}
          recoverDeparture={recoverDeparture}
          beginJump={beginJump}
          beginLocate={beginLocate}
          locateRef={locateRef}
          onMove={(move) => {
            const direction =
              move.source === "page-turn" ? move.direction : undefined;
            const finish = recordMove(direction, false, move.source);
            return () => {
              finish?.();
              if (direction === undefined) return;
              const controller = pagesRef.current;
              const spreadStart = controller?.spreadStartKey() ?? 0;
              const at =
                spreadStart === 0
                  ? "start"
                  : controller?.atEnd()
                    ? "end"
                    : "spread";
              reportResolvedTurn(direction, {
                path: navigationDocumentPath(window.location.href),
                fragment: null,
                at,
                spreadStart,
              });
            };
          }}
          rememberView={rememberView}
          onEdges={setEdges}
          onSpread={onSpread}
          onExhausted={onExhausted}
        />
      )}
      {pages && positionActions}
      {pages ? (
        <PagesOrderNav
          n={n}
          length={readingOrder.length}
          edges={edges}
          estimate={showDocument && !doc.isError ? estimate : null}
          onTurn={turn}
        />
      ) : (
        <ScrollOrderNav
          id={id}
          n={n}
          length={readingOrder.length}
          onNavigate={(href) => {
            if (!canNavigate()) return false;
            flushNavigation();
            const target = readingNFromLocation(href);
            const direction =
              target !== null && target > n
                ? "next"
                : target !== null && target < n
                  ? "previous"
                  : undefined;
            setNavigationIntent("move", href, {
              source: "turn",
              ...(direction ? { direction } : {}),
            });
            return true;
          }}
        />
      )}
      {!pages && (account || historyOwner || temporary) && (
        <div className="reading-scroll-dock">
          {(excerpts || historyLink) && (
            <div className="reading-scroll-tools flex items-center">
              {excerpts}
              {historyLink}
            </div>
          )}
          {temporary && positionActions}
        </div>
      )}
      <TableOfContents
        open={contentsOpen}
        onClose={() => setContentsOpen(false)}
        onCurrentEntry={() => setPlacementKey((key) => key + 1)}
        canNavigate={canNavigate}
        beginJump={beginJump}
        bookId={id}
        readingOrder={manifest.data.readingOrder}
        toc={manifest.data.toc ?? []}
      />
    </div>
  );
}
