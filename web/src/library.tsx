import {
  type QueryClient,
  type QueryFilters,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ChangeEvent,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isAdministrator, unreachableMessage, useIdentity } from "./auth";
import { continueReadingBook } from "./continue-reading";
import { excerptAccount } from "./identity-api";
import { formatProgressLine } from "./progress-line";

type Book = {
  id: string;
  title: string;
  authors: string[];
  progress?: number;
  savedAt?: number;
  importedAt?: number;
  inBookshelf?: boolean;
};

type Outcome = { ok: boolean; text: string };

async function fetchBooks(path: string): Promise<Book[]> {
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(`${path} answered ${res.status}`);
  }
  return res.json();
}

// The books query prefix lets accepted position saves refresh activity.
export const catalogQuery = queryOptions({
  queryKey: ["books", "catalog"],
  queryFn: () => fetchBooks("/api/library/books"),
});

// Uploads one EPUB and returns what to tell the user.
async function importBook(file: File): Promise<Outcome> {
  const res = await fetch("/api/books", {
    method: "POST",
    headers: { "Content-Type": "application/epub+zip" },
    body: file,
  });
  const body = await res.json().catch(() => null);
  if (res.ok) {
    return { ok: true, text: `Imported ${body.title}.` };
  }
  return {
    ok: false,
    text:
      body?.error ?? `Something went wrong (${res.status}). Please try again.`,
  };
}

// Changes a bookshelf membership or removes a book from Library. A removal 404 means the book is unavailable.
async function changeBook(
  book: Book,
  add: boolean,
  shared: boolean,
  global = false,
): Promise<Outcome> {
  const res = await fetch(
    `/api/${global ? "library/books" : shared ? "bookshelf" : "books"}/${book.id}`,
    {
      method: add ? "PUT" : "DELETE",
    },
  );
  if (add) {
    return res.ok
      ? { ok: true, text: `Added ${book.title} to My Bookshelf.` }
      : {
          ok: false,
          text: `${book.title} could not be added to My Bookshelf (${res.status}). Please try again.`,
        };
  }
  const destination = global ? "Library" : "My Bookshelf";
  if (res.ok || res.status === 404) {
    return { ok: true, text: `Removed ${book.title} from ${destination}.` };
  }
  return {
    ok: false,
    text: `${book.title} could not be removed from ${destination} (${res.status}). Please try again.`,
  };
}

async function reconcileRemoval(queryClient: QueryClient, id: string) {
  const filters = {
    predicate: ({ queryKey }) =>
      (queryKey[0] === "manifest" || queryKey[0] === "document") &&
      queryKey[1] === id,
  } satisfies QueryFilters;
  await queryClient.cancelQueries(filters);
  // A disabled query may still have a reader observing it.
  queryClient.removeQueries({
    predicate: (query) =>
      filters.predicate(query) && query.getObserversCount() === 0,
  });
  await queryClient.resetQueries(filters);
}

// Asks to confirm removing a book. Cancel, Escape and a
// click outside dismiss the dialog.
function DeleteDialog({
  book,
  global,
  onClose,
  onConfirm,
}: {
  book: Book | null;
  global: boolean;
  onClose: () => void;
  onConfirm: (book: Book) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (book && !dialog?.open) {
      dialog?.showModal();
    } else if (!book && dialog?.open) {
      dialog.close();
    }
  }, [book]);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes the dialog natively.
    <dialog
      ref={ref}
      aria-labelledby={`${id}-heading`}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          event.currentTarget.close();
        }
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded bg-(--panel-bg) p-4 text-(--page-fg) shadow-xl backdrop:bg-black/40"
    >
      {book && (
        <div className="flex flex-col gap-4">
          <h2 id={`${id}-heading`} className="text-lg font-semibold">
            {global ? "Remove from Library" : "Remove from My Bookshelf"}
          </h2>
          <p className="wrap-anywhere">
            Remove <strong>{book.title}</strong>{" "}
            {global
              ? "from Library for everyone? All saved reading positions are kept."
              : "from My Bookshelf? The book remains available in Library. Your reading position is kept."}
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => ref.current?.close()}
              className="rounded border border-stone-300 px-3 py-1.5"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(book)}
              className="rounded bg-red-700 px-3 py-1.5 text-white"
            >
              Remove
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

const cardMenuItemClasses =
  "rounded px-3 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--action-accent)]";

// Keep the trigger mounted while the menu and confirmation come and go.
function CardMenu({
  book,
  showExcerpts,
  onAction,
  onGlobalRemove,
  add,
}: {
  book: Book;
  showExcerpts: boolean;
  add: boolean;
  onAction: (button: HTMLButtonElement) => void;
  onGlobalRemove?: (button: HTMLButtonElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pointerOpen, setPointerOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLButtonElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    const anchor = root.current;
    const popup = menu.current;
    if (!open || !anchor || !popup) return;
    const position = () => {
      const gutter = 8;
      const viewportWidth = document.documentElement.clientWidth;
      popup.style.maxWidth = `${viewportWidth - 2 * gutter}px`;
      const box = anchor.getBoundingClientRect();
      const left = Math.max(
        gutter,
        Math.min(box.right, viewportWidth - gutter) - popup.offsetWidth,
      );
      popup.style.left = `${left - box.left}px`;
      const height = popup.offsetHeight;
      const fitsAbove = box.top >= height + gutter;
      const clipsBelow = box.bottom + height + gutter > window.innerHeight;
      popup.style.top = `${clipsBelow && fitsAbove ? -height : box.height}px`;
    };
    position();
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(position)
        : null;
    observer?.observe(popup);
    window.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    item.current?.focus();
    const close = () => {
      setOpen(false);
      button.current?.focus();
    };
    const outside = (event: MouseEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      // Clicking another control (e.g. another card's ⋯) moves focus there;
      // only restore our trigger when the click landed on inert content.
      const target = event.target as Element;
      if (target.closest?.("a, button, input, select, textarea, [tabindex]")) {
        setOpen(false);
      } else {
        close();
      }
    };
    const key = (event: KeyboardEvent) => {
      setPointerOpen(false);
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("click", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  return (
    <div ref={root} className="relative self-end">
      <button
        ref={button}
        type="button"
        aria-label={`More actions for ${book.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(event) => {
          setPointerOpen(event.detail > 0);
          setOpen(!open);
        }}
        className="rounded px-3 py-1 text-xl focus-visible:outline-2 focus-visible:outline-[var(--action-accent)] [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
      >
        ⋯
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={`Actions for ${book.title}`}
          className="absolute z-10 grid w-max gap-1 rounded-md border border-(--text-rule) bg-(--panel-bg) p-1 shadow-lg"
        >
          <button
            ref={item}
            role="menuitem"
            type="button"
            data-pointer-open={pointerOpen || undefined}
            onClick={() => {
              setOpen(false);
              if (button.current) onAction(button.current);
            }}
            className={`${cardMenuItemClasses} hover:bg-stone-100 data-[pointer-open]:focus:outline-none`}
          >
            {add ? "Add to My Bookshelf" : "Remove from My Bookshelf"}
          </button>
          {showExcerpts && (
            <Link
              role="menuitem"
              to="/books/$id/excerpts"
              params={{ id: book.id }}
              className={cardMenuItemClasses}
            >
              Excerpts
            </Link>
          )}
          {onGlobalRemove && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setOpen(false);
                if (button.current) onGlobalRemove(button.current);
              }}
              className={`${cardMenuItemClasses} bg-red-700 text-white hover:bg-red-800`}
            >
              Remove from Library
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// The book's cover thumbnail, or its title when the server has no usable
// cover for it. The thumbnail repeats the title next to it, so it has no alt
// text.
export function Cover({ book }: { book: Book }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative aspect-[2/3] w-full overflow-hidden rounded bg-stone-200 shadow-sm group-hover:shadow-lg">
      {failed ? (
        <div
          data-testid="cover-placeholder"
          aria-hidden="true"
          className="flex h-full items-center justify-center p-2 text-center text-sm font-medium text-stone-700 wrap-anywhere"
        >
          {book.title}
        </div>
      ) : (
        <img
          src={`/api/books/${book.id}/thumbnail`}
          alt=""
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      )}
      {book.progress !== undefined && (
        <div
          role="progressbar"
          aria-label={`Reading progress: ${book.progress}%`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={book.progress}
          aria-valuetext={`${book.progress}%`}
          className="absolute inset-x-0 bottom-0 h-1.5 bg-white shadow-[0_0_0_1px_#1c1917]"
        >
          <div
            className="h-full bg-[var(--action-accent)]"
            style={{ width: `${book.progress}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function ResumeLink({ id }: { id: string }) {
  return (
    <Link
      to="/books/$id/read"
      params={{ id }}
      className="w-fit rounded bg-[var(--action-accent)] px-4 py-2 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--action-accent)]"
    >
      Resume
    </Link>
  );
}

export function BookshelfPage() {
  return <LibraryPage shared={false} />;
}

export function SharedLibraryPage() {
  return <LibraryPage shared />;
}

function LibraryPage({ shared }: { shared: boolean }) {
  const queryClient = useQueryClient();
  const me = useIdentity();
  const administrator = shared && isAdministrator(me);
  const showExcerpts =
    !shared && me.isSuccess && Boolean(excerptAccount(me.data));
  const shelf = useQuery({
    queryKey: ["books"],
    queryFn: () => fetchBooks("/api/books"),
    enabled: !shared,
  });
  const catalog = useQuery(catalogQuery);
  const books = shared ? catalog : shelf;
  const continuing = shared
    ? undefined
    : continueReadingBook(catalog.data ?? []);
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const visibleBooks = books.data?.filter(
    (book) =>
      !shared ||
      book.title.toLowerCase().includes(term) ||
      book.authors.some((author) => author.toLowerCase().includes(term)),
  );
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, setPending] = useState(false);
  const importing = useRef(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) reset();
    };
    const reset = () => {
      depth = 0;
      setDragging(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") reset();
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", reset);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", reset);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", reset);
    };
  }, []);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState<Book | null>(null);

  const [globalRemoval, setGlobalRemoval] = useState(false);

  async function updateBook(book: Book, add = false, global = false) {
    setConfirming(null);
    setOutcome(null);
    let result: Outcome;
    try {
      result = await changeBook(book, add, shared, global);
    } catch {
      result = {
        ok: false,
        text: unreachableMessage,
      };
    }
    setOutcome(result);
    if (result.ok) {
      // Invalidation reads the current session even if this response belongs to
      // a user who has already signed out.
      if (global) await queryClient.cancelQueries({ queryKey: ["books"] });
      await Promise.all([
        global ? reconcileRemoval(queryClient, book.id) : undefined,
        queryClient.invalidateQueries({ queryKey: ["books"] }),
      ]);
    }
  }

  async function runImport(file: File) {
    if (importing.current) return;
    importing.current = true;
    setOutcome(null);
    setPending(true);
    try {
      setOutcome(await importBook(file));
    } catch {
      setOutcome({
        ok: false,
        text: unreachableMessage,
      });
    } finally {
      if (fileInput.current) fileInput.current.value = "";
      importing.current = false;
      setPending(false);
      await queryClient.invalidateQueries({ queryKey: ["books"] });
    }
  }

  function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (file) void runImport(file);
  }

  const onDrop = useEffectEvent((event: DragEvent) => {
    if (importing.current) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const file = files.find(
      (file) =>
        /\.epub$/i.test(file.name) || file.type === "application/epub+zip",
    );
    if (file) void runImport(file);
    else setOutcome({ ok: false, text: "Please choose an EPUB file." });
  });
  useEffect(() => {
    const drop = (event: DragEvent) => onDrop(event);
    window.addEventListener("drop", drop);
    return () => window.removeEventListener("drop", drop);
  }, []);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-4 border-dashed border-[var(--action-accent)] bg-(--page-bg) text-xl font-semibold">
          Drop an EPUB to import it
        </div>
      )}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={`${id}-heading`} className="text-lg font-semibold">
            {shared ? "Library" : "My Bookshelf"}
          </h2>
          <Link to={shared ? "/" : "/library"} className="underline">
            {shared ? "My Bookshelf" : "Library"}
          </Link>
          <button
            type="button"
            className="rounded bg-[var(--action-accent)] px-4 py-2 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--action-accent)] disabled:cursor-wait"
            disabled={pending}
            onClick={() => fileInput.current?.click()}
          >
            {pending ? "Importing…" : "Import EPUB"}
          </button>
        </div>
        <label htmlFor={`${id}-file`} className="sr-only">
          Import an EPUB
        </label>
        <input
          ref={fileInput}
          id={`${id}-file`}
          className="sr-only"
          tabIndex={-1}
          type="file"
          accept=".epub,application/epub+zip"
          disabled={pending}
          onChange={onFileChosen}
        />
        {outcome?.ok && <p role="status">{outcome.text}</p>}
        {outcome && !outcome.ok && (
          <p role="alert" className="text-red-700">
            {outcome.text}
          </p>
        )}
        {shared && (
          <label className="flex flex-col gap-1">
            Search Library
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="rounded border border-stone-400 p-2"
            />
          </label>
        )}
        {(books.isError || catalog.isError) && (
          <p role="alert" className="text-red-700">
            The library could not be loaded. Please reload the page.
          </p>
        )}
        {books.data?.length === 0 && (
          <p>
            {shared
              ? "No books in Library yet."
              : "No books yet. Browse Library or import an EPUB to start reading."}
          </p>
        )}
        {continuing && (
          <section
            aria-labelledby={`${id}-continue`}
            className="py-2 sm:w-fit sm:max-w-xl"
          >
            <h2 id={`${id}-continue`} className="mb-3 text-lg font-semibold">
              Continue reading
            </h2>
            <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
              <Link
                to="/books/$id"
                params={{ id: continuing.id }}
                aria-label="View book details"
                className="w-24 shrink-0 sm:w-40"
              >
                <Cover key={continuing.id} book={continuing} />
              </Link>
              <div className="flex min-w-0 flex-col items-start gap-2">
                <h3
                  className="line-clamp-2 text-xl font-semibold wrap-anywhere"
                  title={continuing.title}
                >
                  <Link to="/books/$id" params={{ id: continuing.id }}>
                    {continuing.title}
                  </Link>
                </h3>
                {continuing.authors.length > 0 && (
                  <p
                    className="line-clamp-2 text-sm wrap-anywhere"
                    title={continuing.authors.join(", ")}
                  >
                    {continuing.authors.join(", ")}
                  </p>
                )}
                <p className="text-sm">
                  {formatProgressLine(
                    continuing.progress,
                    continuing.savedAt,
                    Date.now(),
                  )}
                </p>
                <ResumeLink id={continuing.id} />
              </div>
            </div>
          </section>
        )}
        {shared && books.data?.length && visibleBooks?.length === 0 ? (
          <p>No matching books.</p>
        ) : null}
        {visibleBooks && visibleBooks.length > 0 && (
          <>
            <h2 id={`${id}-all-books`} className="text-lg font-semibold">
              All books
            </h2>
            <ul
              aria-labelledby={`${id}-all-books`}
              className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4"
            >
              {visibleBooks.map((book) => (
                <li
                  key={book.id}
                  className="group flex min-w-0 max-w-[180px] flex-col gap-1"
                >
                  <Link
                    to={shared ? "/books/$id/read" : "/books/$id"}
                    params={{ id: book.id }}
                    className="flex flex-col gap-1 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--action-accent)]"
                  >
                    <Cover book={book} />
                    <span
                      title={book.title}
                      className="line-clamp-2 font-medium wrap-anywhere"
                    >
                      {book.title}
                    </span>
                    {book.authors.length > 0 && (
                      <span
                        title={book.authors.join(", ")}
                        className="truncate text-sm text-stone-600"
                      >
                        {" "}
                        <span className="sr-only">by </span>
                        {book.authors.join(", ")}
                      </span>
                    )}
                  </Link>
                  {!shared && <ResumeLink id={book.id} />}
                  <CardMenu
                    book={book}
                    showExcerpts={showExcerpts}
                    add={shared && !book.inBookshelf}
                    onGlobalRemove={
                      administrator
                        ? (button) => {
                            deleteTrigger.current = button;
                            setGlobalRemoval(true);
                            setConfirming(book);
                          }
                        : undefined
                    }
                    onAction={(button) => {
                      if (shared && !book.inBookshelf) {
                        button.focus();
                        void updateBook(book, true);
                        return;
                      }
                      deleteTrigger.current = button;
                      setGlobalRemoval(false);
                      setConfirming(book);
                    }}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <DeleteDialog
        book={globalRemoval && !administrator ? null : confirming}
        global={globalRemoval}
        onClose={() => {
          setConfirming(null);
          deleteTrigger.current?.focus();
        }}
        onConfirm={(book) => void updateBook(book, false, globalRemoval)}
      />
    </div>
  );
}
