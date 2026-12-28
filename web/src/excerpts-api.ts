import { queryOptions } from "@tanstack/react-query";
import { type BlockRange, resolveBlockRange } from "./position";

type ExcerptContent = { href: string; text: string; range: BlockRange };
export type ReadingExcerpt = ExcerptContent & { id: number };

export function resolveExcerpt(
  article: HTMLElement,
  excerpt: Pick<ExcerptContent, "range" | "text">,
) {
  const range = resolveBlockRange(
    article,
    excerpt.range.start,
    excerpt.range.end,
  );
  return range?.toString() === excerpt.text ? range : null;
}

function collection(bookId: string) {
  return `/api/books/${encodeURIComponent(bookId)}/excerpts`;
}

export function excerptsQuery(bookId: string, account: string) {
  return queryOptions({
    queryKey: ["excerpts", account, bookId],
    async queryFn({ signal }): Promise<ReadingExcerpt[]> {
      const response = await fetch(collection(bookId), { signal });
      if (!response.ok) throw new Error("Could not load excerpts.");
      return response.json();
    },
    retry: false,
  });
}

const failures: Partial<Record<number, string>> = {
  400: "invalid",
  401: "unauthorized",
  403: "unauthorized",
  404: "unavailable",
  409: "conflict",
};

function jsonBody(body: object) {
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function saveExcerpt(
  bookId: string,
  expectedAccount: string,
  idempotencyKey: string,
  content: ExcerptContent,
): Promise<{ status: string; id?: number }> {
  const request = jsonBody({ expectedAccount, idempotencyKey, ...content });
  // The API applies its limit to the entire JSON request.
  if (new TextEncoder().encode(request.body).length > 64 * 1024)
    return { status: "invalid" };
  try {
    const response = await fetch(collection(bookId), {
      method: "POST",
      ...request,
    });
    if (response.status === 201) {
      const { id } = await response.json();
      if (Number.isSafeInteger(id) && id > 0) return { status: "saved", id };
    }
    return { status: failures[response.status] ?? "failed" };
  } catch {
    return { status: "failed" };
  }
}

export async function deleteExcerpt(
  bookId: string,
  expectedAccount: string,
  id: number,
) {
  const response = await fetch(`${collection(bookId)}/${id}`, {
    method: "DELETE",
    ...jsonBody({ expectedAccount }),
  });
  if (!response.ok) throw new Error("Could not delete excerpt.");
}
