import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { SetupPage, SignInPage } from "./auth";
import { BookDetailsPage } from "./book-details";
import { BookmarksPage } from "./bookmarks-page";
import { ExcerptsPage } from "./excerpts-page";
import { BookshelfPage, SharedLibraryPage } from "./library";
import { ReaderPage } from "./reader";
import { HistoryPage } from "./reader-history";
import { LatestBookResumePage, ResumePage } from "./resume";
import { Shell } from "./shell";

const rootRoute = createRootRoute({ component: Shell });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: BookshelfPage,
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  component: SharedLibraryPage,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signin",
  validateSearch: (search: Record<string, unknown>): { intent?: "resume" } =>
    search.intent === "resume" ? { intent: "resume" } : {},
  component: SignInPage,
});

const latestBookResumeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/resume",
  component: LatestBookResumePage,
});

const bookDetailsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id",
  component: BookDetailsPage,
});

// Resume address: opens the stored document, or the first at its top (ADR-0005).
const resumeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id/read",
  component: ResumePage,
});

// One URL per document in the reading order, n counting from 1 (ADR-0005).
const readRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id/read/$n",
  component: ReaderPage,
});

const excerptsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id/excerpts",
  component: ExcerptsPage,
});

const bookmarksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id/bookmarks",
  component: BookmarksPage,
});

const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/books/$id/history",
  component: HistoryPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  libraryRoute,
  setupRoute,
  signInRoute,
  latestBookResumeRoute,
  bookDetailsRoute,
  resumeRoute,
  readRoute,
  excerptsRoute,
  bookmarksRoute,
  historyRoute,
]);

export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
