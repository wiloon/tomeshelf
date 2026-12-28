import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createHistoryQueue } from "./history-queue";
import { identityQuery } from "./identity-api";
import type { Locator } from "./position";
import { type PositionSave, readingTabId, savePosition } from "./position-api";
import { createSaveQueue, type SaveQueue } from "./save-queue";

const debounceMs = 500;

type PositionQueue = {
  history: ReturnType<typeof createHistoryQueue>;
  // Records a move and schedules a debounced save.
  change: (bookId: string, locator: Locator) => void;
  // A pending departure skips its debounce and precedes later moves.
  depart: () => void;
  // Settle saves before ending the session, without retrying failed values.
  flush: () => Promise<void>;
  // Best-effort send on unload, even beside a save in flight.
  pagehide: () => void;
};

const PositionQueueContext = createContext<PositionQueue | null>(null);

// The position save queue lives at app level, so a pending departing save
// survives the reader unmounting; the library refetches once it settles.
export function PositionQueueProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [history] = useState(() => createHistoryQueue(readingTabId()));
  useEffect(() => {
    const identify = () => {
      const me = queryClient.getQueryState(identityQuery.queryKey);
      history.identify(me?.status === "success" ? me.data : undefined);
    };
    identify();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] === identityQuery.queryKey[0]) identify();
    });
    return () => {
      unsubscribe();
      history.identify(undefined);
    };
  }, [history, queryClient]);
  // Set around hide/pagehide sends, which happen synchronously inside the
  // queue call, so those requests are keepalive whatever visibilityState says.
  const [keepalive] = useState({ on: false });
  const [queue] = useState<SaveQueue<PositionSave>>(() =>
    createSaveQueue<PositionSave>({
      delay: debounceMs,
      send: (value) =>
        savePosition(value, {
          keepalive: keepalive.on || document.visibilityState === "hidden",
        }).then(() => {
          void queryClient.invalidateQueries({ queryKey: ["books"] });
        }),
    }),
  );
  const withKeepalive = useCallback(
    (fn: () => void) => {
      keepalive.on = true;
      try {
        fn();
      } finally {
        keepalive.on = false;
      }
    },
    [keepalive],
  );

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        withKeepalive(() => queue.hidden());
      }
    };
    const onPageHide = () => withKeepalive(() => queue.pagehide());
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [queue, withKeepalive]);

  const api = useMemo<PositionQueue>(
    () => ({
      history,
      change(bookId, locator) {
        queue.change({ bookId, locator });
      },
      flush: () => queue.flush(),
      depart() {
        withKeepalive(() => queue.depart());
      },
      pagehide() {
        withKeepalive(() => queue.pagehide());
      },
    }),
    [history, queue, withKeepalive],
  );

  return (
    <PositionQueueContext.Provider value={api}>
      {children}
    </PositionQueueContext.Provider>
  );
}

export function usePositionQueue(): PositionQueue {
  const ctx = useContext(PositionQueueContext);
  if (!ctx) {
    throw new Error("usePositionQueue needs a PositionQueueProvider");
  }
  return ctx;
}
