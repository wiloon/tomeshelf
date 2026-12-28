import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type HistorySource, historyURL } from "./history-queue";
import { historyAccount, identityQuery } from "./identity-api";
import { sameLocation } from "./location-state";
import { subscribeNavigationReports } from "./navigation-intent";
import type { Locator } from "./position";
import { usePositionQueue } from "./position-queue";
import type { BookmarkSave } from "./reader-bookmarks";

type Point = { locator: Locator; writeOrder?: number };
type Entry = Point & {
  writeOrder: number;
  acceptedAt: string;
  source: HistorySource;
};
type Path = { points: Point[]; cursor: number; seeded: boolean };
const retentionURL = (bookId: string) => `${historyURL(bookId)}/retention`;
function isHistoryLimit(limit: unknown): limit is number {
  return (
    typeof limit === "number" &&
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= 1000
  );
}

function join(points: Point[], locator: Locator): Point[] {
  const last = points.at(-1);
  return last && sameLocation(last.locator, locator)
    ? [...points.slice(0, -1), { ...last, locator }]
    : [...points, { locator }];
}

export function useReaderHistory(bookId: string, account: string | undefined) {
  const client = useQueryClient();
  const { history } = usePositionQueue();
  const scope = useMemo(
    () => ["location-history", account, bookId] as const,
    [account, bookId],
  );
  const active = useRef<typeof scope | undefined>(scope);
  const revision = useRef(0);
  const reconcileRetention = useRef<typeof scope | undefined>(undefined);
  useLayoutEffect(() => {
    active.current = scope;
    return () => {
      active.current = undefined;
    };
  }, [scope]);
  const retentionKey = ["history-retention", account, bookId] as const;
  const mutationKey = ["save-history-retention", account, bookId] as const;
  const saving = useIsMutating({ mutationKey, exact: true }) > 0;
  function isCurrent() {
    const me = client.getQueryState(identityQuery.queryKey);
    return (
      account !== undefined &&
      active.current === scope &&
      me?.status === "success" &&
      historyAccount(me.data) === account
    );
  }
  const query = useQuery({
    queryKey: scope,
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
      if (isCurrent()) {
        revision.current++;
        reconcileRetention.current = scope;
      }
      // Reset cancels reads started before pruning and removes their cached rows.
      void client.resetQueries({ queryKey: scope, exact: true });
      await client.cancelQueries({ queryKey: retentionKey, exact: true });
      if (isCurrent()) client.setQueryData(retentionKey, limit);
      else void client.resetQueries({ queryKey: retentionKey, exact: true });
    },
  });
  useEffect(
    () =>
      history.subscribe((owner, id) => {
        if (owner === account && id === bookId)
          void client.invalidateQueries({ queryKey: scope, exact: true });
      }),
    [account, bookId, client, history, scope],
  );

  const [saved, setSaved] = useState<Path & { scope: typeof scope }>();
  const path = saved?.scope === scope ? saved : undefined;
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
        const combined = [...join([...rows].reverse(), first.locator), ...rest];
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
      const keep = ({ locator, writeOrder }: Point) =>
        writeOrder === undefined
          ? !pruned || rows.some((row) => sameLocation(row.locator, locator))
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
          keep(current) ? current : { locator: current.locator },
          ...after,
        ],
      };
    });
  }, [hasPath, rows, scope]);

  const settled = useCallback(
    (locator: Locator, moved: boolean) => {
      if (!account || active.current !== scope) return;
      setSaved((previous) => {
        const current = previous?.scope === scope ? previous : undefined;
        if (current && !moved) return previous;
        const points = join(
          current?.points.slice(0, current.cursor + 1) ?? [],
          locator,
        );
        return {
          scope,
          points,
          cursor: points.length - 1,
          seeded: current?.seeded ?? false,
        };
      });
    },
    [account, scope],
  );

  function placement(point: Point, selected: boolean) {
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
        const latest = client.getQueryData<Entry[]>(scope);
        setSaved((previous) => {
          const current = previous?.scope === scope ? previous : undefined;
          const points: Point[] = selected
            ? (latest ?? [])
                .filter((row) => row.writeOrder <= (point.writeOrder ?? 0))
                .reverse()
            : (current?.points ?? []).slice();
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

  return {
    settled,
    placement,
    query,
    retentionKey,
    saving,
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
    back: path?.points[path.cursor - 1],
    forward: path?.points[path.cursor + 1],
  };
}

function HistoryLimit({
  history,
}: {
  history: ReturnType<typeof useReaderHistory>;
}) {
  const query = useQuery({
    queryKey: history.retentionKey,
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
        if (valid && count !== limit && !history.saving) setConfirmation(count);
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
            disabled={confirming || history.saving}
            onChange={(event) =>
              setDraft({ base: limit, text: event.target.value })
            }
          />
        </label>
        <button
          type="submit"
          className="rounded border px-2 py-1 disabled:opacity-50"
          disabled={!valid || count === limit || confirming || history.saving}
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
              disabled={confirmation === limit || history.saving}
              onClick={() => {
                setConfirmation(undefined);
                history.saveLimit(confirmation);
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
      {history.saving && <p role="status">Saving history limit…</p>}
      {history.saveFailed && (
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
  label,
  go,
  bookmark,
}: {
  history: ReturnType<typeof useReaderHistory>;
  label: (href: string) => string;
  go: (point: Point, selected: boolean) => boolean;
  bookmark?: BookmarkSave;
}) {
  const { query, back, forward, saving, savedLimit } = history;
  const refreshing = savedLimit && query.data == null && query.isFetching;
  const refreshFailed = savedLimit && query.data == null && !query.isFetching;
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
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
  function choose(point: Point, selected = false) {
    const started = go(point, selected);
    setFailed(!started);
    if (started && selected) dialog.current?.close();
  }
  const directionButton = (
    point: Point | undefined,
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
      <button
        type="button"
        className="reading-toolbar-control"
        aria-haspopup="dialog"
        aria-label="Location history"
        title="Location history"
        onClick={() => {
          setFailed(false);
          setOpen(true);
          dialog.current?.showModal();
          void query.refetch();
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
        <span className="hidden sm:inline">Location history</span>
      </button>
      {directionButton(forward, "Forward", "→")}
      {failed && !open && (
        <p
          role="status"
          className="absolute top-full z-10 rounded bg-(--page-bg) p-2 shadow"
        >
          Could not open that location.
        </p>
      )}
      {createPortal(
        <dialog
          ref={dialog}
          aria-label="Location history"
          onClose={() => setOpen(false)}
          className="m-auto max-h-[80vh] w-full max-w-md overflow-y-auto bg-(--page-bg) p-4 text-(--page-fg) shadow-xl backdrop:bg-black/40"
        >
          <div className="flex justify-between gap-4">
            <h2 className="text-lg font-semibold">Location history</h2>
            <button
              type="button"
              className="underline"
              onClick={() => dialog.current?.close()}
            >
              Close
            </button>
          </div>
          {open && <HistoryLimit history={history} />}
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
          {query.isSuccess && query.data?.length === 0 && (
            <p>No locations yet.</p>
          )}
          {failed && <p role="status">Could not open that location.</p>}
          {bookmark?.feedback}
          <ol className="mt-3 flex flex-col gap-3">
            {open &&
              query.data?.map((entry) => {
                const text = entry.locator.clicked?.text ?? entry.locator.text;
                return (
                  <li key={entry.writeOrder}>
                    <button
                      type="button"
                      disabled={saving}
                      className="block w-full text-start wrap-anywhere underline"
                      onClick={() => choose(entry, true)}
                    >
                      {label(entry.locator.href)} ·{" "}
                      {Math.round(entry.locator.locations.progression * 100)}% ·{" "}
                      {sources[entry.source]}
                      <time
                        className="block text-sm"
                        dateTime={entry.acceptedAt}
                      >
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
                    {bookmark && (
                      <button
                        type="button"
                        className="reading-toolbar-control underline"
                        disabled={saving || bookmark.disabled}
                        onClick={() => bookmark.save(entry.locator)}
                      >
                        Save bookmark
                      </button>
                    )}
                  </li>
                );
              })}
          </ol>
        </dialog>,
        document.body,
      )}
    </fieldset>
  );
}
