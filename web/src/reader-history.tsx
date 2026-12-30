import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useIdentity } from "./auth";
import { manifestQuery } from "./book-queries";
import { type HistorySource, historyURL } from "./history-queue";
import {
  bookmarkAccount,
  currentHistoryAccount,
  historyAccount,
  identityQuery,
} from "./identity-api";
import { sameLocation } from "./location-state";
import { isLatestNavigation, setNavigationIntent } from "./navigation-intent";
import { bookTitle, documentLabel, sameHref } from "./navigator";
import type { Locator } from "./position";
import { usePositionQueue } from "./position-queue";
import { useBookmarkActions, useBookmarkList } from "./reader-bookmarks";

type Entry = {
  locator: Locator;
  writeOrder: number;
  acceptedAt: string;
  source: HistorySource;
};

const route = getRouteApi("/books/$id/history");
const locationUnavailable = "Could not open that location.";
let pendingUnavailableBookId: string | null = null;

declare module "@tanstack/react-router" {
  interface HistoryState {
    historyUnavailable?: boolean;
  }
}
const retentionURL = (bookId: string) => `${historyURL(bookId)}/retention`;
function isHistoryLimit(limit: unknown): limit is number {
  return (
    typeof limit === "number" &&
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= 1000
  );
}

function historyQueryKey(account: string | undefined, bookId: string) {
  return ["location-history", account, bookId] as const;
}

function retentionQueryKey(account: string | undefined, bookId: string) {
  return ["history-retention", account, bookId] as const;
}

function retentionMutationKey(account: string | undefined, bookId: string) {
  return ["save-history-retention", account, bookId] as const;
}

function historyQueryOptions(bookId: string, account: string | undefined) {
  return queryOptions({
    queryKey: historyQueryKey(account, bookId),
    enabled: Boolean(account),
    retry: false,
    async queryFn({ signal }): Promise<Entry[] | null> {
      const params = new URLSearchParams({ expectedAccount: account ?? "" });
      const res = await fetch(`${historyURL(bookId)}?${params}`, {
        signal,
        redirect: "manual",
      });
      if ([0, 401, 403, 404, 405, 410, 501].includes(res.status)) return null;
      if (!res.ok) throw new Error("Could not load location history.");
      const entries: Entry[] = await res.json();
      return entries.sort((a, b) => b.writeOrder - a.writeOrder);
    },
  });
}

function useHistoryRetention(bookId: string, account: string | undefined) {
  const client = useQueryClient();
  const scope = useMemo(
    () => historyQueryKey(account, bookId),
    [account, bookId],
  );
  const active = useRef<typeof scope | undefined>(scope);
  useLayoutEffect(() => {
    active.current = scope;
    return () => {
      active.current = undefined;
    };
  }, [scope]);
  const retentionKey = useMemo(
    () => retentionQueryKey(account, bookId),
    [account, bookId],
  );
  const mutationKey = useMemo(
    () => retentionMutationKey(account, bookId),
    [account, bookId],
  );
  const saving = useIsMutating({ mutationKey, exact: true }) > 0;
  const isCurrent = useCallback(() => {
    const me = client.getQueryState(identityQuery.queryKey);
    return (
      account !== undefined &&
      active.current === scope &&
      me?.status === "success" &&
      historyAccount(me.data) === account
    );
  }, [account, client, scope]);
  const save = useMutation({
    mutationKey,
    async mutationFn({ limit }: { limit: number; scope: typeof scope }) {
      const res = await fetch(retentionURL(bookId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit, expectedAccount: account }),
        redirect: "manual",
      });
      if (res.status !== 204)
        throw new Error("Could not save the history limit.");
      // Reset cancels reads started before pruning and removes their cached rows.
      void client.resetQueries({ queryKey: scope, exact: true });
      await client.cancelQueries({ queryKey: retentionKey, exact: true });
      if (isCurrent()) client.setQueryData(retentionKey, limit);
      else void client.resetQueries({ queryKey: retentionKey, exact: true });
    },
  });
  return {
    scope,
    retentionKey,
    mutationKey,
    saving,
    isCurrent,
    saveFailed: save.variables?.scope === scope && save.isError,
    savedLimit: save.variables?.scope === scope && save.isSuccess,
    saveLimit(limit: number) {
      const loaded = client.getQueryState<number>(retentionKey);
      if (
        isCurrent() &&
        loaded?.status === "success" &&
        limit !== loaded.data &&
        !client.isMutating({ mutationKey, exact: true })
      ) {
        save.mutate({ limit, scope });
      }
    },
  };
}

function HistoryLimit({
  retention,
}: {
  retention: ReturnType<typeof useHistoryRetention>;
}) {
  const query = useQuery({
    queryKey: retention.retentionKey,
    retry: false,
    async queryFn({ queryKey: [, account, bookId], signal }) {
      const params = new URLSearchParams({ expectedAccount: account ?? "" });
      const res = await fetch(`${retentionURL(bookId)}?${params}`, {
        signal,
        redirect: "manual",
        cache: "no-store",
      });
      if (res.ok) {
        const { account: validated, limit } = await res.json();
        if (account && validated === account && isHistoryLimit(limit))
          return limit;
      }
      throw new Error("Could not load the history limit.");
    },
  });
  const [draft, setDraft] = useState<{ base: number; text: string }>();
  const [confirmation, setConfirmation] = useState<number>();
  const confirming = confirmation !== undefined;
  const limit = query.data;
  const text = draft && draft.base === limit ? draft.text : String(limit ?? "");
  const count = Number(text);
  const valid = /^\d+$/.test(text) && isHistoryLimit(count);

  if (query.isError)
    return <p role="status">Could not load the history limit.</p>;
  if (limit === undefined) return <p role="status">Loading history limit…</p>;
  return (
    <form
      className="mt-3 border-b border-current/20 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && count !== limit && !retention.saving)
          setConfirmation(count);
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1">
          History limit
          <input
            className="w-28 rounded border px-2 py-1"
            type="number"
            min="1"
            max="1000"
            required
            value={text}
            disabled={confirming || retention.saving}
            onChange={(event) =>
              setDraft({ base: limit, text: event.target.value })
            }
          />
        </label>
        <button
          type="submit"
          className="rounded border px-2 py-1 disabled:opacity-50"
          disabled={!valid || count === limit || confirming || retention.saving}
        >
          Save limit
        </button>
      </div>
      <p className="mt-1 text-sm">Enter a whole number from 1 to 1000.</p>
      {confirmation !== undefined && (
        <div className="mt-2 rounded border p-2">
          <p>
            The oldest entries beyond {confirmation} are removed immediately.
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            <button
              type="button"
              className="rounded border px-2 py-1"
              disabled={confirmation === limit || retention.saving}
              onClick={() => {
                setConfirmation(undefined);
                retention.saveLimit(confirmation);
              }}
            >
              Confirm save
            </button>
            <button
              type="button"
              className="underline"
              onClick={() => setConfirmation(undefined)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {retention.saving && <p role="status">Saving history limit…</p>}
      {retention.saveFailed && (
        <p role="status">Could not save the history limit.</p>
      )}
    </form>
  );
}

const sources: Record<HistorySource, string> = {
  click: "Click",
  "page-turn": "Page turn",
  scroll: "Scroll",
  "jump-departure": "Jump departure",
  "jump-arrival": "Jump arrival",
};

const documentProgress = new Intl.NumberFormat(undefined, {
  style: "percent",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function HistoryPage() {
  const { id } = route.useParams();
  const router = useRouter();
  const failedReturn = useLocation({
    select: (location) => Boolean(location.state.historyUnavailable),
  });
  const backedRef = useRef(false);
  useEffect(() => {
    if (!failedReturn) {
      backedRef.current = false;
      return;
    }
    if (backedRef.current) return;
    backedRef.current = true;
    router.history.back();
  }, [failedReturn, router]);
  const me = useIdentity();
  const account = me.isSuccess ? historyAccount(me.data) : undefined;
  const bookmarkOwner = me.isSuccess ? bookmarkAccount(me.data) : undefined;
  return (
    <section
      aria-labelledby="location-history-heading"
      className="mx-auto max-w-[70ch] space-y-4"
    >
      <Link to="/" className="underline">
        My Bookshelf
      </Link>
      <h2 id="location-history-heading" className="text-2xl font-semibold">
        Location history
      </h2>
      {failedReturn ? null : account ? (
        <BookHistory
          key={JSON.stringify([account, id, bookmarkOwner])}
          bookId={id}
          account={account}
          bookmarkOwner={bookmarkOwner}
        />
      ) : (
        <p role="status">
          {me.isPending
            ? "Loading location history…"
            : "Location history is unavailable."}
        </p>
      )}
    </section>
  );
}

function BookHistory({
  bookId,
  account,
  bookmarkOwner,
}: {
  bookId: string;
  account: string;
  bookmarkOwner: string | undefined;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const retention = useHistoryRetention(bookId, account);
  const { scope, mutationKey, saving, savedLimit } = retention;
  const { history } = usePositionQueue();
  useLayoutEffect(
    () =>
      history.subscribe((owner, id) => {
        if (owner !== account || id !== bookId) return;
        const filters = { queryKey: scope, exact: true };
        // A first fetch may still be reading the list from before the append.
        void client
          .cancelQueries(filters)
          .then(() => client.invalidateQueries(filters));
      }),
    [account, bookId, client, history, scope],
  );
  const query = useQuery({
    ...historyQueryOptions(bookId, account),
    refetchOnMount: "always",
  });
  const manifest = useQuery({
    ...manifestQuery(bookId),
    enabled: query.isSuccess && query.data !== null,
  });
  const bookmarks = useBookmarkActions(bookmarkOwner, bookId);
  const bookmarkList = useBookmarkList(bookmarkOwner ?? "", bookId, {
    enabled: Boolean(bookmarkOwner),
    refetchOnMount: "always",
  });
  const bookmarkVerified =
    bookmarkList.isFetchedAfterMount && bookmarkList.isSuccess;
  const bookmarkReady = bookmarkVerified && !bookmarkList.isFetching;
  const bookmarkDisabled =
    !bookmarkReady ||
    saving ||
    bookmarks.change.isPending ||
    bookmarks.retrySave;
  const [feedback, setFeedback] = useState(() =>
    pendingUnavailableBookId === bookId ? locationUnavailable : undefined,
  );
  useEffect(() => {
    if (pendingUnavailableBookId === bookId) pendingUnavailableBookId = null;
  }, [bookId]);
  const refreshing = savedLimit && query.data == null && query.isFetching;
  const refreshFailed = savedLimit && query.data == null && !query.isFetching;
  const readingOrder = manifest.data?.readingOrder ?? [];

  function openRow(entry: Entry) {
    if (currentHistoryAccount(client) !== account || saving) return;
    const index = readingOrder.findIndex((link) =>
      sameHref(link.href, entry.locator.href),
    );
    if (index < 0) {
      setFeedback(locationUnavailable);
      return;
    }
    setFeedback(undefined);
    const params = { id: bookId, n: String(index + 1) };
    const target = router.buildLocation({
      to: "/books/$id/read/$n",
      params,
    }).pathname;
    setNavigationIntent("move", target, {
      source: "history",
      force: true,
      locator: entry.locator,
      history: {
        account,
        onUnavailable: (token) =>
          queueMicrotask(() => {
            if (
              !isLatestNavigation(token) ||
              router.state.location.pathname !== target
            )
              return;
            pendingUnavailableBookId = bookId;
            void router.navigate({
              to: "/books/$id/history",
              params: { id: bookId },
              replace: true,
              state: { historyUnavailable: true },
            });
          }),
      },
      locatorPlacement: {
        valid: () => {
          const latest = client.getQueryData<Entry[] | null>(scope);
          return (
            currentHistoryAccount(client) === account &&
            !client.isMutating({ mutationKey, exact: true }) &&
            !!latest &&
            latest.some((row) => row.writeOrder === entry.writeOrder)
          );
        },
      },
    });
    void router.navigate({
      to: "/books/$id/read/$n",
      params,
      resetScroll: false,
    });
  }

  return (
    <>
      {manifest.data && (
        <h3 className="wrap-anywhere text-xl font-medium">
          {bookTitle(manifest.data)}
        </h3>
      )}
      <details>
        <summary className="w-fit cursor-pointer rounded px-2 py-1 text-sm hover:bg-(--page-rule) focus-visible:outline-2 focus-visible:outline-(--action-accent)">
          History settings
        </summary>
        <HistoryLimit retention={retention} />
      </details>
      {savedLimit && (
        <p role="status">
          {refreshing
            ? "History limit saved. Refreshing location history…"
            : refreshFailed
              ? "History limit saved. Could not refresh location history."
              : "History limit saved."}
        </p>
      )}
      {refreshFailed && (
        <button
          type="button"
          className="underline"
          onClick={() => void query.refetch()}
        >
          Retry history refresh
        </button>
      )}
      {!savedLimit && query.isPending && (
        <p role="status">Loading location history…</p>
      )}
      {!refreshFailed && query.isError && (
        <p role="status">Could not load location history.</p>
      )}
      {!refreshFailed && query.data === null && (
        <p role="status">Location history is unavailable.</p>
      )}
      {manifest.isError && (
        <>
          <p role="status">Could not load book details.</p>
          <button
            type="button"
            className="underline"
            disabled={manifest.isFetching}
            onClick={() => void manifest.refetch()}
          >
            Retry book details
          </button>
        </>
      )}
      {query.isSuccess && query.data?.length === 0 && <p>No locations yet.</p>}
      {feedback && <p role="status">{feedback}</p>}
      {bookmarkOwner &&
        !bookmarkReady &&
        (bookmarkList.isError && !bookmarkList.isFetching ? (
          <div>
            <p role="status">Could not load bookmarks.</p>
            <button
              type="button"
              className="underline"
              onClick={() => void bookmarkList.refetch()}
            >
              Retry bookmark lookup
            </button>
          </div>
        ) : (
          <p role="status">Loading bookmarks…</p>
        ))}
      {bookmarkOwner && bookmarks.action?.kind === "save" && (
        <fieldset disabled={!bookmarkReady || saving}>
          {bookmarks.feedback}
        </fieldset>
      )}
      <ol className="mt-3 divide-y divide-(--page-rule)">
        {query.data?.map((entry) => {
          const text = entry.locator.clicked?.text ?? entry.locator.text;
          const quote = text?.highlight
            ? `${text.before ?? ""}${text.highlight}${text.after ?? ""}`.trim()
            : "";
          const label = documentLabel(readingOrder, entry.locator.href);
          const saved =
            bookmarkVerified &&
            bookmarkList.data.some(({ locator }) =>
              sameLocation(locator, entry.locator),
            );
          const bookmarkLabel = saved ? "Bookmark saved" : "Save bookmark";
          return (
            <li key={entry.writeOrder} className="flex items-start gap-2 py-2">
              <button
                type="button"
                disabled={saving || !manifest.data}
                className="min-w-0 flex-1 rounded px-2 py-2 text-start wrap-anywhere enabled:cursor-pointer enabled:hover:bg-(--page-rule) focus-visible:outline-2 focus-visible:outline-(--action-accent) disabled:opacity-60"
                onClick={() => openRow(entry)}
              >
                <span className="line-clamp-2 font-medium">
                  {quote || label}
                </span>{" "}
                <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-sm text-(--reading-progress-label)">
                  {quote && <span>{label}</span>}{" "}
                  <span>
                    {documentProgress.format(
                      entry.locator.locations.progression,
                    )}
                  </span>{" "}
                  <time dateTime={entry.acceptedAt}>
                    {new Date(entry.acceptedAt).toLocaleString()}
                  </time>{" "}
                  <span>{sources[entry.source]}</span>
                </span>
              </button>
              {bookmarkOwner && (
                <button
                  type="button"
                  className="grid size-11 shrink-0 place-items-center rounded enabled:cursor-pointer enabled:hover:bg-(--page-rule) focus-visible:outline-2 focus-visible:outline-(--action-accent)"
                  aria-label={bookmarkLabel}
                  title={bookmarkLabel}
                  disabled={saved || bookmarkDisabled}
                  onClick={() => bookmarks.save(entry.locator)}
                >
                  <svg
                    aria-hidden="true"
                    className={
                      saved
                        ? "size-5 text-(--action-accent)"
                        : `size-5 ${bookmarkDisabled ? "opacity-50" : ""}`
                    }
                    viewBox="0 0 24 24"
                    fill={saved ? "currentColor" : "none"}
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M6 3h12v18l-6-4-6 4z" />
                  </svg>
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
