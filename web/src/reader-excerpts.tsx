import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type MouseEventHandler,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { excerptsQuery, saveExcerpt } from "./excerpts-api";
import { subscribeNavigationReports } from "./navigation-intent";
import { contentId } from "./navigator";
import { captureBlockRange } from "./position";

type Feedback = {
  text: string;
  created?: boolean;
  retry?: boolean;
  durationMs?: number;
};

export function ReaderExcerpts({
  bookId,
  account,
  address,
  href,
  onLeave,
}: {
  bookId: string;
  account: string;
  address: string;
  href: string | undefined;
  onLeave: MouseEventHandler<HTMLAnchorElement>;
}) {
  const client = useQueryClient();
  const saveAttempt = useRef(0);
  const lastAddress = useRef(address);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<Feedback | null>(null);
  const query = excerptsQuery(bookId, account);

  const dismiss = useCallback((keepRetry = false) => {
    ++saveAttempt.current;
    setSaving(false);
    setStatus((current) => (keepRetry && current?.retry ? current : null));
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = subscribeNavigationReports(() => dismiss(true));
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
      status.durationMs ?? 4000,
    );
    return () => window.clearTimeout(timer);
  }, [status]);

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
        durationMs: 3000,
      });
    } else {
      setStatus({
        text: "Could not save the excerpt. Select the text and try again.",
        retry: true,
      });
    }
  }

  return (
    <div className="reading-excerpts relative flex items-center">
      <button
        type="button"
        className="reading-toolbar-control"
        aria-label="Save excerpt"
        title="Save excerpt"
        disabled={saving || !href}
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
            <>
              <path
                d="m10 10 7-7 4 4-7 7m-4-4 4 4-4 4-4-4 4-4Zm-4 4-3 5 5-3"
                strokeLinejoin="round"
              />
              <line x1="3" y1="22" x2="12" y2="22" strokeLinecap="round" />
            </>
          )}
        </svg>
      </button>
      <Link
        to="/books/$id/excerpts"
        params={{ id: bookId }}
        className="reading-toolbar-control"
        aria-label="Excerpts"
        title="Excerpts"
        onClick={onLeave}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M10 6a6 6 0 0 0-6 6v5h6v-5H4" strokeLinejoin="round" />
          <path d="M20 6a6 6 0 0 0-6 6v5h6v-5h-6" strokeLinejoin="round" />
        </svg>
      </Link>
      <span
        aria-live="polite"
        aria-atomic="true"
        className="reading-excerpt-status"
      >
        {status?.text}
      </span>
    </div>
  );
}
