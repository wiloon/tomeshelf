import { Outlet, useLocation } from "@tanstack/react-router";

import { useEffect } from "react";

import { AccountMenu } from "./auth";

export function Shell() {
  const { pathname } = useLocation();
  const reading = /^\/books\/[^/]+\/read(?:\/|$)/.test(pathname);
  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, []);
  return (
    <div
      className={`reading-shell min-h-dvh bg-(--page-bg) text-(--page-fg) ${reading ? "reader-shell" : ""}`}
    >
      {/* Reserve the reader header height before the identity arrives. */}
      <header
        className={`flex items-center justify-between shrink-0 border-b border-(--page-rule) px-4 ${reading ? "h-12 gap-2" : "gap-4 py-3"}`}
      >
        <h1
          className={`flex shrink-0 items-center gap-2 font-semibold tracking-tight ${reading ? "text-sm" : "text-xl"}`}
        >
          {reading && <img src="/brand.svg" alt="" width={24} height={24} />}
          Tomeshelf
        </h1>
        {reading && (
          <div
            id="reader-location-controls"
            className="flex items-center empty:hidden"
          />
        )}
        {pathname !== "/signin" && pathname !== "/setup" && (
          <AccountMenu compact={reading} />
        )}
      </header>
      <main className="px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
