import type { ReadyArticle } from "./extension-bridge";
import { resolveBlockRange } from "./position";

const requestEvent = "tomeshelf:excerpt-save";
const ackEvent = "tomeshelf:excerpt-save-ack";
const maxIdLength = 128;
// The excerpt API applies this limit to the entire JSON request.
const maxBodyBytes = 64 * 1024;
const failures: Partial<Record<number, string>> = {
  400: "invalid",
  401: "unauthorized",
  403: "unauthorized",
  404: "unavailable",
  409: "conflict",
};

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object")
    return value as Record<string, unknown>;
}

function endpoint(value: unknown) {
  const { block, offset } = object(value) ?? {};
  if (typeof block === "number" && typeof offset === "number")
    return { block, offset };
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= maxIdLength
  );
}

export function attachExcerptSave(
  { article, identity, detailOf }: ReadyArticle,
  expectedAccount: string,
  href: string,
) {
  async function save(event: Event) {
    const detail = detailOf(event);
    if (!detail) return;
    const { requestId, idempotencyKey } = detail;
    if (!validId(requestId)) return;
    const ack = (status: string, id?: number) =>
      article.dispatchEvent(
        new CustomEvent(ackEvent, {
          detail:
            id === undefined
              ? { requestId, status }
              : { requestId, status, id },
        }),
      );
    if (
      detail.bookId !== identity.bookId ||
      detail.document !== identity.document ||
      detail.render !== identity.render
    ) {
      ack("stale");
      return;
    }
    const span = object(detail.range);
    const start = endpoint(span?.start);
    const end = endpoint(span?.end);
    const text =
      start && end && resolveBlockRange(article, start, end)?.toString();
    if (!validId(idempotencyKey) || !text) {
      ack("invalid");
      return;
    }

    const body = JSON.stringify({
      expectedAccount,
      href,
      idempotencyKey,
      text,
      range: { start, end },
    });
    if (new TextEncoder().encode(body).length > maxBodyBytes) {
      ack("invalid");
      return;
    }
    try {
      const response = await fetch(
        `/api/books/${encodeURIComponent(identity.bookId)}/excerpts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        },
      );
      if (response.status === 201) {
        const { id } = await response.json();
        if (Number.isSafeInteger(id) && id > 0) {
          ack("saved", id);
          return;
        }
      }
      ack(failures[response.status] ?? "failed");
    } catch {
      // A lost response can be retried with the same idempotency key.
      ack("failed");
    }
  }

  article.addEventListener(requestEvent, save);
  article.dataset.tomeshelfExcerptSave = "1";
  return () => {
    delete article.dataset.tomeshelfExcerptSave;
    article.removeEventListener(requestEvent, save);
  };
}
