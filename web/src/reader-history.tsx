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
import {
  isLatestNavigation,
  setNavigationIntent,
  subscribeNavigationReports,
} from "./navigation-intent";
import { bookTitle, documentLabel, sameHref } from "./navigator";
import {
  clearHistoryReturn,
  type HistoryPath,
  type HistoryPoint,
  markHistoryReturnPruned,
  peekHistoryReturn,
} from "./pending-restore";
import type { Locator } from "./position";
import { usePositionQueue } from "./position-queue";
import { useBookmarkActions } from "./reader-bookmarks";

type Entry = HistoryPoint & {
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
const pruneListeners = new Set<(account: string, bookId: string) => void>();

function notifyHistoryPruned(account: string, bookId: string) {
  markHistoryReturnPruned(account, bookId);
  for (const listener of pruneListeners) listener(account, bookId);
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

export function historyQueryKey(account: string | undefined, bookId: string) {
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

type ScopedHistoryPath = HistoryPath & {
  scope: ReturnType<typeof historyQueryKey>;
};

function settleHistoryPath(
  previous: ScopedHistoryPath | undefined,
  scope: ReturnType<typeof historyQueryKey>,
  locator: Locator,
  moved: boolean,
): ScopedHistoryPath | undefined {
  const current = previous?.scope === scope ? previous : undefined;
  if (current && !moved) return previous;
  const prefix = current?.points.slice(0, current.cursor + 1) ?? [];
  const base = moved
    ? prefix.map((point) =>
        point.endpoint ? { locator: point.locator } : point,
      )
    : prefix;
  const points = join(base, locator, moved ? undefined : true);
  return {
    scope,
    points,
    cursor: points.length - 1,
    seeded: current?.seeded ?? false,
  };
}

function join(
  points: HistoryPoint[],
  locator: Locator,
  endpoint?: true,
): HistoryPoint[] {
  const last = points.at(-1);
  return last && sameLocation(last.locator, locator)
    ? [...points.slice(0, -1), { ...last, locator }]
    : [...points, endpoint ? { locator, endpoint } : { locator }];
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
      if (account !== undefined && currentHistoryAccount(client) === account) {
        notifyHistoryPruned(account, bookId);
      }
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

export function useReaderHistory(
  bookId: string,
  account: string | undefined,
  initialReturn?: { path?: HistoryPath; pruned: boolean } | null,
) {
  const client = useQueryClient();
  const { history } = usePositionQueue();
  const revision = useRef(0);
  const reconcileRetention = useRef<
    ReturnType<typeof historyQueryKey> | undefined
  >(undefined);
  const retention = useHistoryRetention(bookId, account);
  const { scope, mutationKey, saving, isCurrent } = retention;
  useLayoutEffect(() => {
    const onPruned = (owner: string, id: string) => {
      if (owner === account && id === bookId) {
        revision.current++;
        reconcileRetention.current = scope;
      }
    };
    pruneListeners.add(onPruned);
    return () => {
      pruneListeners.delete(onPruned);
    };
  }, [account, bookId, scope]);
  const query = useQuery(historyQueryOptions(bookId, account));
  useEffect(
    () =>
      history.subscribe((owner, id) => {
        if (owner === account && id === bookId)
          void client.invalidateQueries({ queryKey: scope, exact: true });
      }),
    [account, bookId, client, history, scope],
  );

  const [saved, setSaved] = useState<HistoryPath & { scope: typeof scope }>(
    () => {
      if (initialReturn?.path) {
        if (initialReturn.pruned) reconcileRetention.current = scope;
        return { scope, ...initialReturn.path };
      }
      return undefined as unknown as HistoryPath & { scope: typeof scope };
    },
  );
  const appliedReturn = useRef(Boolean(initialReturn?.path));
  useLayoutEffect(() => {
    if (appliedReturn.current || !initialReturn?.path || !account) return;
    appliedReturn.current = true;
    if (initialReturn.pruned) reconcileRetention.current = scope;
    setSaved({ scope, ...initialReturn.path });
  }, [account, initialReturn, scope]);

  const path = saved?.scope === scope ? saved : undefined;
  const pathRef = useRef(path);
  pathRef.current = path;
  const rows = query.data;
  const hasPath = path !== undefined;
  useLayoutEffect(() => {
    if (!hasPath || !rows) return;
    const pruned = reconcileRetention.current === scope;
    if (pruned) reconcileRetention.current = undefined;
    setSaved((previous) => {
      if (previous?.scope !== scope) return previous;
      const { points, cursor, seeded } = previous;
      if (!seeded) {
        // The tab starts at the placed view, after any retained locations.
        const [first, ...rest] = points;
        const combined = [
          ...join([...rows].reverse(), first.locator, first.endpoint),
          ...rest,
        ];
        return {
          scope,
          points: combined,
          cursor: combined.length - 1,
          seeded: true,
        };
      }
      // Refresh removes evicted targets without incorporating new rows into
      // this path. An evicted current row becomes a tab-local viewing point.
      const retained = new Set(rows.map((row) => row.writeOrder));
      const keep = ({ locator, writeOrder, endpoint }: HistoryPoint) =>
        writeOrder === undefined
          ? Boolean(endpoint) ||
            !pruned ||
            rows.some((row) => sameLocation(row.locator, locator))
          : retained.has(writeOrder);
      const before = points.slice(0, cursor).filter(keep);
      const current = points[cursor];
      const after = points.slice(cursor + 1).filter(keep);
      if (before.length + after.length === points.length - 1 && keep(current))
        return previous;
      return {
        ...previous,
        cursor: before.length,
        points: [
          ...before,
          keep(current)
            ? current
            : { locator: current.locator, endpoint: true },
          ...after,
        ],
      };
    });
  }, [hasPath, rows, scope]);

  const settled = useCallback(
    (locator: Locator, moved: boolean) => {
      if (!account || !isCurrent()) return;
      const next = settleHistoryPath(pathRef.current, scope, locator, moved);
      if (next && next !== pathRef.current) pathRef.current = next;
      setSaved(
        (previous) =>
          settleHistoryPath(previous, scope, locator, moved) ?? previous,
      );
    },
    [account, isCurrent, scope],
  );

  const commitSelected = useCallback(
    (writeOrder: number, locator: Locator) => {
      const latest = client.getQueryData<Entry[] | null>(scope);
      setSaved((previous) => {
        const points: HistoryPoint[] = (latest ?? [])
          .filter((row) => row.writeOrder <= writeOrder)
          .reverse();
        const cursor = points.findIndex((p) => p.writeOrder === writeOrder);
        if (cursor < 0) return previous;
        points[cursor] = { writeOrder, locator };
        return { scope, points, cursor, seeded: true };
      });
    },
    [client, scope],
  );

  function placement(point: HistoryPoint, selected: boolean) {
    const started = revision.current;
    return {
      valid: () => {
        const latest = client.getQueryData<Entry[] | null>(scope);
        return (
          isCurrent() &&
          started === revision.current &&
          !client.isMutating({ mutationKey, exact: true }) &&
          !!latest &&
          (point.writeOrder === undefined ||
            latest.some((row) => row.writeOrder === point.writeOrder))
        );
      },
      commit(locator: Locator) {
        if (selected && point.writeOrder !== undefined) {
          commitSelected(point.writeOrder, locator);
          return;
        }
        setSaved((previous) => {
          const current = previous?.scope === scope ? previous : undefined;
          const points = (current?.points ?? []).slice();
          const cursor = points.findIndex(
            (p) =>
              p === point ||
              (point.writeOrder !== undefined &&
                p.writeOrder === point.writeOrder),
          );
          if (cursor < 0) return previous;
          points[cursor] = { ...point, locator };
          return { scope, points, cursor, seeded: true };
        });
      },
    };
  }

  const snapshot = useCallback((): HistoryPath | undefined => {
    const current = pathRef.current;
    if (!current) return undefined;
    return {
      points: current.points.slice(),
      cursor: current.cursor,
      seeded: current.seeded,
    };
  }, []);

  return {
    settled,
    commitSelected,
    placement,
    snapshot,
    query,
    saving,
    back: path?.points[path.cursor - 1],
    forward: path?.points[path.cursor + 1],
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

export function ReaderHistory({
  history,
  go,
}: {
  history: ReturnType<typeof useReaderHistory>;
  go: (point: HistoryPoint) => boolean;
}) {
  const { query, back, forward, saving } = history;
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      subscribeNavigationReports((report) => {
        if (report.source === "history")
          setFailed(
            report.outcome === "cancel" && report.reason !== "superseded",
          );
      }),
    [],
  );
  function choose(point: HistoryPoint) {
    const started = go(point);
    setFailed(!started);
  }
  const directionButton = (
    point: HistoryPoint | undefined,
    direction: string,
    arrow: string,
  ) => (
    <button
      type="button"
      className="reading-toolbar-control"
      disabled={!point || !query.data || saving}
      aria-label={`Location ${direction}`}
      title={`Location ${direction}`}
      onClick={() => point && choose(point)}
    >
      {arrow}
    </button>
  );
  return (
    <fieldset
      className="relative flex justify-center"
      aria-label="Location navigation"
    >
      {directionButton(back, "Back", "←")}
      {directionButton(forward, "Forward", "→")}
      {failed && (
        <p
          role="status"
          className="absolute top-full z-10 rounded bg-(--page-bg) p-2 shadow"
        >
          {locationUnavailable}
        </p>
      )}
    </fieldset>
  );
}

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
      <Link to="/" className="underline" onClick={() => clearHistoryReturn()}>
        My Bookshelf
      </Link>
      <h2 id="location-history-heading" className="text-2xl font-semibold">
        Location history
      </h2>
      {failedReturn ? null : account ? (
        <BookHistory
          key={JSON.stringify([account, id])}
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
  const query = useQuery({
    ...historyQueryOptions(bookId, account),
    refetchOnMount: "always",
  });
  const manifest = useQuery({
    ...manifestQuery(bookId),
    enabled: query.isSuccess && query.data !== null,
  });
  const bookmarks = useBookmarkActions(bookmarkOwner, bookId);
  const bookmarkDisabled = bookmarks.change.isPending || bookmarks.retrySave;
  const [feedback, setFeedback] = useState(() =>
    pendingUnavailableBookId === bookId ? locationUnavailable : undefined,
  );
  useEffect(() => {
    if (pendingUnavailableBookId === bookId) pendingUnavailableBookId = null;
  }, [bookId]);
  const refreshing = savedLimit && query.data == null && query.isFetching;
  const refreshFailed = savedLimit && query.data == null && !query.isFetching;
  const readingOrder = manifest.data?.readingOrder ?? [];

  const label = (target: string) => documentLabel(readingOrder, target);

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
    const directEntry = peekHistoryReturn(account, bookId) === null;
    setNavigationIntent("move", target, {
      source: "history",
      force: true,
      locator: entry.locator,
      history: {
        account,
        bookId,
        writeOrder: entry.writeOrder,
        directEntry,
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
      <HistoryLimit retention={retention} />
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
      {bookmarkOwner && bookmarks.action?.kind === "save" && bookmarks.feedback}
      <ol className="mt-3 flex flex-col gap-3">
        {query.data?.map((entry) => {
          const text = entry.locator.clicked?.text ?? entry.locator.text;
          return (
            <li key={entry.writeOrder}>
              <button
                type="button"
                disabled={saving || !manifest.data}
                className="block w-full text-start wrap-anywhere underline"
                onClick={() => openRow(entry)}
              >
                {label(entry.locator.href)} ·{" "}
                {Math.round(entry.locator.locations.progression * 100)}% ·{" "}
                {sources[entry.source]}
                <time className="block text-sm" dateTime={entry.acceptedAt}>
                  {new Date(entry.acceptedAt).toLocaleString()}
                </time>
                {text?.highlight && (
                  <span className="block text-sm">
                    {text.before}
                    {text.highlight}
                    {text.after}
                  </span>
                )}
              </button>
              {bookmarkOwner && (
                <button
                  type="button"
                  className="reading-toolbar-control underline"
                  disabled={saving || bookmarkDisabled}
                  onClick={() => bookmarks.save(entry.locator)}
                >
                  Save bookmark
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
