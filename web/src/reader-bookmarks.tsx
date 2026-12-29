import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import { bookmarkAccount, identityQuery } from "./identity-api";
import { subscribeNavigationReports } from "./navigation-intent";
import type { Locator } from "./position";
import { ReaderDialog } from "./reader-dialog";

type Bookmark = { id: number; locator: Locator };
type Change =
  | { kind: "save"; locator: Locator; requestId: string }
  | { kind: "delete"; id: number };

export function useBookmarkActions(
  account: string | undefined,
  bookId: string,
) {
  const client = useQueryClient();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  function isCurrent() {
    const me = client.getQueryState(identityQuery.queryKey);
    return (
      account !== undefined &&
      active.current &&
      me?.status === "success" &&
      bookmarkAccount(me.data) === account
    );
  }
  const key = ["bookmarks", account, bookId] as const;
  const url = `/api/books/${encodeURIComponent(bookId)}/bookmarks`;
  const expected = new URLSearchParams({ expectedAccount: account ?? "" });
  async function request(path: string, init: RequestInit) {
    if (!isCurrent()) throw new Error("Bookmark scope changed.");
    const res = await fetch(path, { ...init, redirect: "manual" });
    if (!res.ok || !isCurrent()) throw new Error("Bookmark request failed.");
    return res;
  }
  const change = useMutation({
    retry: false,
    async mutationFn(action: Change) {
      if (action.kind === "save") {
        await request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedAccount: account,
            requestId: action.requestId,
            locator: action.locator,
          }),
        });
      } else {
        await request(`${url}/${action.id}?${expected}`, { method: "DELETE" });
      }
    },
    async onSuccess() {
      if (!isCurrent()) return;
      await client.cancelQueries({ queryKey: key, exact: true });
      if (isCurrent())
        await client.invalidateQueries({ queryKey: key, exact: true });
    },
  });
  const retrySave = change.isError && change.variables?.kind === "save";
  const action = change.variables;
  const feedback = action && (
    <>
      <p role="status">
        {action.kind === "save"
          ? change.isPending
            ? "Saving bookmark…"
            : change.isError
              ? "Could not save bookmark."
              : "Bookmark saved."
          : change.isPending
            ? "Deleting bookmark…"
            : change.isError
              ? "Could not delete bookmark."
              : "Bookmark deleted."}
      </p>
      {retrySave && (
        <>
          <BookmarkAction onClick={() => change.mutate(action)}>
            Retry save
          </BookmarkAction>
          <BookmarkAction onClick={() => change.reset()}>
            Dismiss
          </BookmarkAction>
        </>
      )}
    </>
  );
  return {
    isCurrent,
    key,
    url,
    expected,
    request,
    change,
    retrySave,
    action,
    feedback,
    save(locator: Locator) {
      if (change.isPending || retrySave || !isCurrent()) return;
      change.mutate({ kind: "save", locator, requestId: crypto.randomUUID() });
    },
  };
}

export function ReaderBookmarks({
  account,
  bookId,
  capture,
  go,
  label,
}: {
  account: string;
  bookId: string;
  capture: () => Locator | null;
  go: (locator: Locator, valid: () => boolean) => boolean;
  label: (href: string) => string;
}) {
  const {
    isCurrent,
    key,
    url,
    expected,
    request,
    change,
    retrySave,
    feedback,
    save: saveLocator,
  } = useBookmarkActions(account, bookId);

  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [locationError, setLocationError] = useState<string>();
  const openingRef = useRef(false);
  useLayoutEffect(() => {
    const unsubscribe = subscribeNavigationReports((report) => {
      if (report.source !== "bookmark" || !openingRef.current) return;
      openingRef.current = false;
      setOpening(false);
      if (report.outcome === "complete") dialog.current?.close();
      else if (report.reason !== "superseded")
        setLocationError("Could not open that location.");
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const list = useQuery({
    queryKey: key,
    enabled: open,
    retry: false,
    async queryFn({ signal }): Promise<Bookmark[]> {
      const res = await request(`${url}?${expected}`, { signal });
      const rows = await res.json();
      if (!isCurrent()) throw new Error("Bookmark scope changed.");
      return rows;
    },
  });
  const disabled = change.isPending || retrySave || opening;

  function save(locator: Locator | null) {
    if (disabled || !isCurrent()) return;
    setLocationError(
      locator ? undefined : "Could not find the current location.",
    );
    if (locator) saveLocator(locator);
  }

  return (
    <>
      <button
        type="button"
        className="reading-toolbar-control"
        aria-haspopup="dialog"
        aria-label="Bookmarks"
        title="Bookmarks"
        onClick={() => {
          setLocationError(undefined);
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M6 3h12v18l-6-4-6 4z" />
        </svg>
        <span className="hidden lg:inline">Bookmarks</span>
      </button>
      <ReaderDialog
        dialog={dialog}
        title="Bookmarks"
        onClose={() => setOpen(false)}
      >
        <BookmarkAction disabled={disabled} onClick={() => save(capture())}>
          Save this location
        </BookmarkAction>
        {feedback}
        {opening && <p role="status">Opening bookmark…</p>}
        {locationError && <p role="status">{locationError}</p>}
        {list.isPending && <p role="status">Loading bookmarks…</p>}
        {list.isError && (
          <>
            <p role="status">Could not load bookmarks.</p>
            <BookmarkAction onClick={() => void list.refetch()}>
              Retry list
            </BookmarkAction>
          </>
        )}
        {list.isSuccess && list.data.length === 0 && <p>No bookmarks yet.</p>}
        <ol className="mt-3 flex flex-col gap-3">
          {open &&
            list.data?.map(({ id, locator }) => (
              <li key={id} className="flex items-start gap-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-start wrap-anywhere underline"
                  disabled={change.isPending || opening}
                  onClick={() => {
                    const started = go(locator, isCurrent);
                    openingRef.current = started;
                    setOpening(started);
                    setLocationError(
                      started ? undefined : "Could not open that location.",
                    );
                  }}
                >
                  {label(locator.href)} ·{" "}
                  {Math.round(locator.locations.progression * 100)}%
                  <span className="block text-sm">
                    {(locator.clicked?.text ?? locator.text)?.highlight}
                  </span>
                </button>
                <BookmarkAction
                  aria-label="Delete bookmark"
                  disabled={disabled}
                  onClick={() => change.mutate({ kind: "delete", id })}
                >
                  Delete
                </BookmarkAction>
              </li>
            ))}
        </ol>
      </ReaderDialog>
    </>
  );
}

function BookmarkAction(props: ComponentProps<"button">) {
  return (
    <button type="button" className="reading-toolbar-control" {...props} />
  );
}
