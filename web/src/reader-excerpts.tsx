import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { excerptsQuery, saveExcerpt } from "./excerpts-api";
import { contentId } from "./navigator";
import { captureBlockRange } from "./position";

export function ReaderExcerpts({
  bookId,
  account,
  href,
}: {
  bookId: string;
  account: string;
  href: string | undefined;
}) {
  const client = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const query = excerptsQuery(bookId, account);
  const excerpts = useQuery({ ...query, enabled: open });

  async function save() {
    const article = document.getElementById(contentId);
    const selection = window.getSelection();
    const selected =
      selection?.rangeCount === 1 ? selection.getRangeAt(0) : null;
    const range = article && selected && captureBlockRange(article, selected);
    if (!href || !range || !selected) {
      setStatus("Select text in a numbered block to save an excerpt.");
      return;
    }
    setBusy(true);
    const result = await saveExcerpt(bookId, account, crypto.randomUUID(), {
      href,
      range,
      text: selected.toString(),
    });
    setBusy(false);
    setStatus(
      result.status === "saved"
        ? "Excerpt saved."
        : "Could not save the excerpt.",
    );
    if (result.status === "saved") void client.invalidateQueries(query);
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 px-2 text-sm">
      <button
        type="button"
        className="underline"
        disabled={busy || !href}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => void save()}
      >
        Save excerpt
      </button>
      <button
        type="button"
        className="underline"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Excerpts
      </button>
      {status && <span role="status">{status}</span>}
      <dialog
        ref={dialog}
        aria-label="Excerpts"
        onClose={() => setOpen(false)}
        className="m-auto max-h-[80vh] w-full max-w-md overflow-y-auto bg-(--page-bg) p-4 text-(--page-fg) shadow-xl backdrop:bg-black/40"
      >
        <div className="flex justify-between gap-4">
          <h2 className="text-lg font-semibold">Excerpts</h2>
          <button
            type="button"
            className="underline"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </div>
        {excerpts.isPending && <p role="status">Loading excerpts…</p>}
        {excerpts.isError && <p role="status">Could not load excerpts.</p>}
        {excerpts.isSuccess && excerpts.data.length === 0 && (
          <p>No saved excerpts.</p>
        )}
        <ul className="flex flex-col gap-3">
          {excerpts.data?.map((excerpt) => (
            <li key={excerpt.id} className="whitespace-pre-wrap break-words">
              {excerpt.text}
            </li>
          ))}
        </ul>
      </dialog>
    </div>
  );
}
