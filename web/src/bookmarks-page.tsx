import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useIdentity } from "./auth";
import { manifestQuery } from "./book-queries";
import { bookmarkAccount } from "./identity-api";
import { bookTitle, documentLabel, NotFoundError } from "./navigator";
import { formatDocumentProgress } from "./progress-line";
import { useBookmarkList } from "./reader-bookmarks";

const route = getRouteApi("/books/$id/bookmarks");

export function BookmarksPage() {
  const { id } = route.useParams();
  const me = useIdentity();
  const account = me.isSuccess ? bookmarkAccount(me.data) : undefined;
  return (
    <section className="mx-auto max-w-[70ch] space-y-4">
      <Link to="/books/$id" params={{ id }} className="underline">
        Book details
      </Link>
      <h2 className="text-2xl font-semibold">Bookmarks</h2>
      {account ? (
        <BookBookmarks
          key={JSON.stringify([account, id])}
          id={id}
          account={account}
        />
      ) : (
        <p role="status">
          {me.isPending ? "Loading bookmarks…" : "Bookmarks are unavailable."}
        </p>
      )}
    </section>
  );
}

function BookBookmarks({ id, account }: { id: string; account: string }) {
  const list = useBookmarkList(account, id, {
    enabled: true,
    refetchOnMount: "always",
  });
  // Verify the account with the server on this visit before showing cached rows.
  const ready = list.isFetchedAfterMount && list.isSuccess && !list.isFetching;
  const manifest = useQuery({ ...manifestQuery(id), enabled: ready });
  if (list.isFetching || manifest.isFetching) {
    return <p role="status">Loading bookmarks…</p>;
  }
  if (
    list.error instanceof NotFoundError ||
    manifest.error instanceof NotFoundError
  ) {
    return <p role="status">Bookmarks are unavailable.</p>;
  }
  if (list.isError || manifest.isError) {
    return <p role="alert">Could not load bookmarks.</p>;
  }
  if (!ready || !manifest.data) return <p role="status">Loading bookmarks…</p>;
  const { readingOrder } = manifest.data;
  return (
    <>
      <p className="font-semibold wrap-anywhere">{bookTitle(manifest.data)}</p>
      {list.data.length === 0 ? (
        <p>No bookmarks yet.</p>
      ) : (
        <ul className="divide-y divide-(--page-rule)">
          {list.data.map(({ id, locator }) => (
            <li key={id} className="py-2 wrap-anywhere">
              {formatDocumentProgress(
                documentLabel(readingOrder, locator.href),
                locator.locations.progression,
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
