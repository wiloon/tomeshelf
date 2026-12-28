import { queryOptions } from "@tanstack/react-query";
import { fetchManifest } from "./navigator";

export function manifestQuery(bookId: string) {
  return queryOptions({
    queryKey: ["manifest", bookId],
    queryFn: () => fetchManifest(bookId),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}
