import { createMemoryHistory } from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "./app";
import { createAppRouter } from "./router";

test("the shell renders the Tomeshelf heading", async () => {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/"] }),
  );
  render(<App router={router} />);

  expect(
    await screen.findByRole("heading", { level: 1, name: "Tomeshelf" }),
  ).toBeVisible();
});

for (const succeed of [true, false]) {
  test(`catalog membership add ${succeed ? "refreshes" : "preserves"} the card`, async () => {
    const book = {
      id: "a".repeat(64),
      title: "Shared book",
      authors: [],
      inBookshelf: false,
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/library/books") return Response.json([book]);
      if (url === `/api/bookshelf/${book.id}` && init?.method === "PUT") {
        if (succeed) book.inBookshelf = true;
        return new Response(null, { status: succeed ? 204 : 500 });
      }
      if (url === "/api/me") return Response.json({ username: "reader" });
      return Response.json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(
        <App
          router={createAppRouter(
            createMemoryHistory({ initialEntries: ["/library"] }),
          )}
        />,
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: "More actions for Shared book",
        }),
      );
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Add to My Bookshelf" }),
      );
      expect(
        await screen.findByRole(succeed ? "status" : "alert"),
      ).toHaveTextContent(succeed ? "Added Shared book" : "could not be added");
      fireEvent.click(
        screen.getByRole("button", { name: "More actions for Shared book" }),
      );
      expect(
        await screen.findByRole("menuitem", {
          name: succeed ? "Remove from My Bookshelf" : "Add to My Bookshelf",
        }),
      ).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });
}
