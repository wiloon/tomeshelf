import { type QueryClient, queryOptions } from "@tanstack/react-query";

type Identity = {
  username: string;
  role?: string;
  privateHistory?: boolean;
  privateExcerpts?: boolean;
  privateBookmarks?: boolean;
};

export function excerptAccount(
  identity: Identity | undefined,
): string | undefined {
  return identity?.privateExcerpts === true
    ? identity.username || undefined
    : undefined;
}

export function historyAccount(
  identity: { username?: string; privateHistory?: boolean } | undefined,
): string | undefined {
  return identity?.privateHistory === true
    ? identity.username || undefined
    : undefined;
}

export function bookmarkAccount(identity: Identity | undefined) {
  return identity?.privateBookmarks === true
    ? identity.username || undefined
    : undefined;
}

export const identityQuery = queryOptions({
  queryKey: ["me"],
  async queryFn(): Promise<Identity> {
    const res = await fetch("/api/me");
    if (!res.ok) {
      throw new Error(`/api/me answered ${res.status}`);
    }
    return res.json();
  },
});

export function currentExcerptAccount(client: QueryClient) {
  const me = client.getQueryState(identityQuery.queryKey);
  return me?.status === "success" ? excerptAccount(me.data) : undefined;
}

export function currentHistoryAccount(client: QueryClient) {
  const me = client.getQueryState(identityQuery.queryKey);
  return me?.status === "success" ? historyAccount(me.data) : undefined;
}
