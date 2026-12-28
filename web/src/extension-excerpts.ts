import { saveExcerpt } from "./excerpts-api";
import type { ReadyArticle } from "./extension-bridge";
import { resolveBlockRange } from "./position";

const requestEvent = "tomeshelf:excerpt-save";
const ackEvent = "tomeshelf:excerpt-save-ack";
const maxIdLength = 128;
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
  onSaved: () => void,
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
    if (!validId(idempotencyKey) || !start || !end || !text) {
      ack("invalid");
      return;
    }

    const { status, id } = await saveExcerpt(
      identity.bookId,
      expectedAccount,
      idempotencyKey,
      {
        href,
        text,
        range: { start, end },
      },
    );
    if (status === "saved") onSaved();
    ack(status, id);
  }

  article.addEventListener(requestEvent, save);
  article.dataset.tomeshelfExcerptSave = "1";
  return () => {
    delete article.dataset.tomeshelfExcerptSave;
    article.removeEventListener(requestEvent, save);
  };
}
