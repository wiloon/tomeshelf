import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  deleteExcerpt,
  excerptsQuery,
  type ReadingExcerpt,
  saveExcerpt,
} from "./excerpts-api";
import { subscribeNavigationReports } from "./navigation-intent";
import { contentId } from "./navigator";
import { captureBlockRange } from "./position";
import { ReaderDialog } from "./reader-dialog";

type Feedback = { text: string; created?: boolean; retry?: boolean };

export function ReaderExcerpts({
  bookId,
  account,
  address,
  href,
  reopen,
}: {
  bookId: string;
  account: string;
  address: string;
  href: string | undefined;
  reopen: (excerpt: ReadingExcerpt) => Promise<boolean>;
}) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const opening = useRef(false);
  const saveAttempt = useRef(0);
  const lastAddress = useRef(address);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Feedback | null>(null);
  const query = excerptsQuery(bookId, account);
  const excerpts = useQuery({ ...query, enabled: open });

  const dismiss = useCallback((keepRetry = false) => {
    ++saveAttempt.current;
    setSaving(false);
    setStatus((current) => (keepRetry && current?.retry ? current : null));
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = subscribeNavigationReports((report) => {
      if (report.source !== "excerpt") {
        dismiss(true);
        return;
      }
      if (!opening.current) return;
      opening.current = false;
      setBusy(false);
      setStatus(
        report.outcome === "complete"
          ? null
          : { text: "Could not reopen the excerpt." },
      );
    });
    return () => {
      ++saveAttempt.current;
      unsubscribe();
    };
  }, [dismiss]);

  // Address changes can precede a navigation report while a document loads.
  useLayoutEffect(() => {
    if (lastAddress.current === address) return;
    lastAddress.current = address;
    dismiss(true);
  }, [address, dismiss]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onWheel = () => dismiss(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
    };
  }, [dismiss]);

  useEffect(() => {
    if (!status || status.retry) return;
    const timer = window.setTimeout(
      () => setStatus((current) => (current === status ? null : current)),
      4000,
    );
    return () => window.clearTimeout(timer);
  }, [status]);

  async function choose(excerpt: ReadingExcerpt) {
    dialog.current?.close();
    opening.current = true;
    setBusy(true);
    setStatus({ text: "Opening excerpt…" });
    if (await reopen(excerpt).catch(() => false)) return;
    opening.current = false;
    setBusy(false);
    setStatus({ text: "Could not reopen the excerpt." });
  }

  async function save() {
    const attempt = ++saveAttempt.current;
    setStatus(null);
    const article = document.getElementById(contentId);
    const selection = window.getSelection();
    const selected =
      selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    const captured =
      article && selected && captureBlockRange(article, selected);
    if (!href || !captured) {
      setStatus({
        text: "Select text in a numbered block to save an excerpt.",
      });
      return;
    }
    setSaving(true);
    const result = await saveExcerpt(bookId, account, crypto.randomUUID(), {
      href,
      ...captured,
    });
    if (result.status === "saved") void client.invalidateQueries(query);
    if (attempt !== saveAttempt.current) return;
    setSaving(false);
    if (result.status === "saved") {
      setStatus({
        text: result.created === false ? "Already saved." : "Excerpt saved.",
        created: result.created,
      });
    } else {
      setStatus({
        text: "Could not save the excerpt. Select the text and try again.",
        retry: true,
      });
    }
  }

  async function remove(id: number) {
    setBusy(true);
    setStatus(null);
    try {
      await deleteExcerpt(bookId, account, id);
      client.setQueryData(query.queryKey, (rows) =>
        rows?.filter((row) => row.id !== id),
      );
      await client.invalidateQueries(query);
    } catch {
      setStatus({ text: "Could not remove the excerpt." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="reading-excerpts relative flex items-center">
      <button
        type="button"
        className="reading-toolbar-control"
        aria-label="Save excerpt"
        title="Save excerpt"
        disabled={busy || saving || !href}
        // Keep the article selection through the button press.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => void save()}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          {status?.created ? (
            <path d="m5 12 4 4L19 6" />
          ) : (
            <path d="M6 4h12v16l-6-4-6 4zM9 9h6m-3-3v6" />
          )}
        </svg>
      </button>
      <button
        type="button"
        className="reading-toolbar-control"
        aria-label="Excerpts"
        title="Excerpts"
        disabled={busy}
        onClick={() => {
          dismiss();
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
          <path d="M8 5h12M8 12h12M8 19h12M3 5h2m-2 7h2m-2 7h2" />
        </svg>
      </button>
      <span
        aria-live="polite"
        aria-atomic="true"
        className="reading-excerpt-status"
      >
        {!open && status?.text}
      </span>
      <ReaderDialog
        dialog={dialog}
        title="Excerpts"
        onClose={() => setOpen(false)}
      >
        {open && status && <p role="status">{status.text}</p>}
        {excerpts.isPending && <p role="status">Loading excerpts…</p>}
        {excerpts.isError && <p role="status">Could not load excerpts.</p>}
        {excerpts.isSuccess && excerpts.data.length === 0 && (
          <p>No saved excerpts.</p>
        )}
        <ul className="flex flex-col gap-3">
          {excerpts.data?.map((excerpt) => (
            <li key={excerpt.id}>
              <button
                type="button"
                className="whitespace-pre-wrap break-words text-start underline"
                onClick={() => void choose(excerpt)}
              >
                {excerpt.text}
              </button>
              <button
                type="button"
                className="ml-3 underline"
                disabled={busy}
                onClick={() => void remove(excerpt.id)}
              >
                Remove excerpt
              </button>
            </li>
          ))}
        </ul>
      </ReaderDialog>
    </div>
  );
}
