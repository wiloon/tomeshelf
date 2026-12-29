import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { manifestQuery } from "./book-queries";
import { Cover, catalogQuery, ResumeLink } from "./library";
import { documentLabel } from "./navigator";
import { fetchPosition, resumeOverviewKey } from "./position-api";

const route = getRouteApi("/books/$id");

function ResumeOverview({ id }: { id: string }) {
  const position = useQuery({
    queryKey: resumeOverviewKey(id),
    queryFn: ({ signal }) => fetchPosition(id, signal),
    retry: false,
  });
  const manifest = useQuery({
    ...manifestQuery(id),
    enabled: Boolean(position.data),
  });
  const locator = position.data;
  let summary: string;
  if (position.isError || (locator && manifest.isError)) {
    summary = "Could not load the saved reading position.";
  } else if (position.isPending || (locator && manifest.isPending)) {
    summary = "Loading reading position…";
  } else if (locator && manifest.data) {
    const label = documentLabel(manifest.data.readingOrder, locator.href);
    summary = `${label} · ${Math.round(locator.locations.progression * 100)}%`;
  } else {
    summary = "No saved reading position.";
  }
  return (
    <div>
      <h3 className="font-semibold">Resume position</h3>
      <p role="status" className="wrap-anywhere">
        {summary}
      </p>
    </div>
  );
}

export function BookDetailsPage() {
  const { id } = route.useParams();
  const catalog = useQuery(catalogQuery);
  const book = catalog.data?.find((entry) => entry.id === id);

  return (
    <section className="mx-auto max-w-[70ch] space-y-4">
      <Link to="/" className="underline">
        My Bookshelf
      </Link>
      {catalog.isPending ? (
        <p role="status">Loading book details…</p>
      ) : catalog.isError ? (
        <p role="alert">Could not load book details.</p>
      ) : book ? (
        <div className="flex flex-col items-start gap-4 sm:flex-row">
          <div className="w-28 shrink-0 sm:w-40">
            <Cover key={id} book={book} />
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <h2 className="text-2xl font-semibold wrap-anywhere">
              {book.title}
            </h2>
            <ResumeOverview id={id} />
            <ResumeLink id={id} />
          </div>
        </div>
      ) : (
        <p role="status">This book is unavailable.</p>
      )}
    </section>
  );
}
