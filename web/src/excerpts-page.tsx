import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { useIdentity } from "./auth";
import { manifestQuery } from "./book-queries";
import {
  deleteExcerpt,
  excerptsQuery,
  type ReadingExcerpt,
} from "./excerpts-api";
import { recordHistoryJump } from "./history-queue";
import { currentExcerptAccount, excerptAccount } from "./identity-api";
import { isLatestNavigation, setNavigationIntent } from "./navigation-intent";
import { bookTitle, sameHref } from "./navigator";
import type { Locator } from "./position";
import { readingTabId } from "./position-api";
import { usePositionQueue } from "./position-queue";
import { validLocator } from "./position-recovery";

const route = getRouteApi("/books/$id/excerpts");
const sourceUnavailable = "Could not reopen the excerpt.";

export type ExcerptDeparture = {
  tabId: string;
  account: string;
  bookId: string;
  locator: Locator;
};

export function createExcerptDeparture(
  account: string,
  bookId: string,
  locator: Locator,
): ExcerptDeparture {
  return { tabId: readingTabId(), account, bookId, locator };
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    excerptUnavailable?: boolean;
    excerptDeparture?: ExcerptDeparture;
  }
}

export function ExcerptsPage() {
  const { id } = route.useParams();
  const me = useIdentity();
  const account = me.isSuccess ? excerptAccount(me.data) : undefined;
  return (
    <section
      aria-labelledby="excerpts-heading"
      className="mx-auto max-w-[70ch] space-y-4"
    >
      <Link to="/" className="underline">
        My Bookshelf
      </Link>
      <h2 id="excerpts-heading" className="text-2xl font-semibold">
        Excerpts
      </h2>
      {account ? (
        <BookExcerpts
          key={JSON.stringify([account, id])}
          bookId={id}
          account={account}
        />
      ) : (
        <p role="status">
          {me.isPending ? "Loading excerpts…" : "Excerpts are unavailable."}
        </p>
      )}
    </section>
  );
}

function BookExcerpts({
  bookId,
  account,
}: {
  bookId: string;
  account: string;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const { history } = usePositionQueue();
  const unavailable = useLocation({
    select: (location) => location.state.excerptUnavailable,
  });
  const rawDeparture = useLocation({
    select: (location) => location.state.excerptDeparture,
  });
  const departure =
    rawDeparture &&
    rawDeparture.tabId === readingTabId() &&
    rawDeparture.account === account &&
    rawDeparture.bookId === bookId &&
    validLocator(rawDeparture.locator)
      ? rawDeparture.locator
      : undefined;
  const query = excerptsQuery(bookId, account);
  const excerpts = useQuery({ ...query, refetchOnMount: "always" });
  // An earlier response in the cache does not authorize this page entry.
  const authorized =
    excerpts.isFetchedAfterMount &&
    excerpts.isSuccess &&
    excerpts.fetchStatus === "idle";
  const manifest = useQuery({ ...manifestQuery(bookId), enabled: authorized });
  const [removing, setRemoving] = useState(false);
  const [feedback, setFeedback] = useState(
    unavailable ? sourceUnavailable : undefined,
  );

  function openSource(excerpt: ReadingExcerpt) {
    if (currentExcerptAccount(client) !== account) return;
    const index =
      manifest.data?.readingOrder.findIndex((link) =>
        sameHref(link.href, excerpt.href),
      ) ?? -1;
    if (index < 0) {
      setFeedback(sourceUnavailable);
      return;
    }
    setFeedback(undefined);
    const params = { id: bookId, n: String(index + 1) };
    const target = router.buildLocation({
      to: "/books/$id/read/$n",
      params,
    }).pathname;
    const writer = history.writer(bookId);
    setNavigationIntent("move", target, {
      source: "excerpt",
      excerpt: {
        account,
        range: excerpt.range,
        text: excerpt.text,
        onUnavailable: (token) =>
          queueMicrotask(() => {
            if (
              !isLatestNavigation(token) ||
              router.state.location.pathname !== target
            )
              return;
            void router.navigate({
              to: "/books/$id/excerpts",
              params: { id: bookId },
              replace: true,
              state: {
                excerptUnavailable: true,
                ...(departure && {
                  excerptDeparture: createExcerptDeparture(
                    account,
                    bookId,
                    departure,
                  ),
                }),
              },
            });
          }),
      },
      recordJump: writer
        ? (arrival) => {
            recordHistoryJump(writer, departure, arrival);
          }
        : undefined,
    });
    void router.navigate({
      to: "/books/$id/read/$n",
      params,
      resetScroll: false,
    });
  }

  async function remove(id: number) {
    if (currentExcerptAccount(client) !== account) return;
    setRemoving(true);
    setFeedback(undefined);
    try {
      await deleteExcerpt(bookId, account, id);
    } catch {
      setFeedback("Could not remove the excerpt.");
    } finally {
      await client.invalidateQueries(query);
      setRemoving(false);
    }
  }

  if (excerpts.fetchStatus !== "idle")
    return <p role="status">Loading excerpts…</p>;
  if (excerpts.isError || manifest.isError)
    return <p role="status">Could not load excerpts.</p>;
  if (!authorized || !manifest.data)
    return <p role="status">Loading excerpts…</p>;

  return (
    <>
      <h3 className="wrap-anywhere text-xl font-medium">
        {bookTitle(manifest.data)}
      </h3>
      {feedback && <p role="status">{feedback}</p>}
      {excerpts.data.length === 0 ? (
        <p>No saved excerpts.</p>
      ) : (
        <ul className="divide-y divide-(--page-rule)">
          {excerpts.data.map((excerpt) => (
            <li key={excerpt.id} className="space-y-3 py-4">
              <p className="whitespace-pre-wrap wrap-anywhere leading-relaxed">
                {excerpt.text}
              </p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                <button
                  type="button"
                  disabled={removing}
                  className="rounded text-sm underline disabled:opacity-60"
                  onClick={() => openSource(excerpt)}
                >
                  Go to passage
                </button>
                <button
                  type="button"
                  disabled={removing}
                  className="rounded text-sm underline disabled:opacity-60"
                  onClick={() => void remove(excerpt.id)}
                >
                  Remove excerpt
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
