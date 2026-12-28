import { queryOptions } from "@tanstack/react-query";

type Identity = {
  username: string;
  role?: string;
  privateHistory?: boolean;
  privateExcerpts?: boolean;
};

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
