import { QueryClient } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";
import { excerptsQuery } from "./excerpts-api";

test("rejects an excerpt list fetched with a switched session", async () => {
  const client = new QueryClient();
  const query = excerptsQuery("book", "displayed+reader");
  const fetchList = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.searchParams.get("expectedAccount") === "displayed+reader") {
        return Promise.resolve(
          Response.json(
            { error: "expectedAccount does not match the session" },
            { status: 403 },
          ),
        );
      }
      return Promise.resolve(
        Response.json([{ id: 1, text: "Other reader's excerpt" }]),
      );
    });
  try {
    await expect(client.fetchQuery(query)).rejects.toThrow(
      "Could not load excerpts.",
    );
    expect(
      client.getQueryData(["excerpts", "displayed+reader", "book"]),
    ).toBeUndefined();
  } finally {
    fetchList.mockRestore();
    client.clear();
  }
});
