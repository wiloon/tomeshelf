export type SaveStatus = "saved" | "saving" | "failed";

export type SaveQueue<T> = {
  // Records the current value and saves it once the debounce has passed.
  change: (value: T) => void;
  // Sends the unsent departure before any later change, even behind an in-flight save.
  depart: () => void;
  // The page became hidden: a pending save skips the rest of its debounce,
  // but still waits for a save in flight.
  hidden: () => void;
  // Sends the latest unsent value and waits for every send to settle,
  // without retrying a value that has already failed.
  flush: () => Promise<void>;
  // The page may be going away: a pending save is sent at once, even with
  // another save in flight.
  pagehide: () => void;
  // Saves the current value again after a failed save.
  retry: () => void;
  status: () => SaveStatus;
  dispose: () => void;
};

// Saves the latest value, debounced, with one save in flight at most, so the
// last save that arrives carries the latest value. The one exception is
// pagehide, which may send a second save beside one in flight. Once such
// overlapping saves have all finished, in whatever order, the queue saves
// the current value once more, so a page that lives on ends with it stored.
export function createSaveQueue<T>({
  delay,
  send,
  onStatus,
}: {
  delay: number;
  send: (value: T) => Promise<void>;
  onStatus?: (status: SaveStatus) => void;
}): SaveQueue<T> {
  let disposed = false;
  type Entry = { value: T };
  let current: Entry | undefined;
  const departures: Entry[] = [];
  let pending = false;
  // Unlike pending, this is not restored by a failed send.
  let unsent = false;
  const active = new Set<Promise<void>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  let overlapped = false;
  let failed = false;
  let reported: SaveStatus = "saved";

  const status = (): SaveStatus => {
    // A failed value stays pending for hide/pagehide, but is not "saving"
    // until a timer or send is actually running.
    if (inFlight > 0 || timer !== undefined) {
      return "saving";
    }
    if (failed) {
      return "failed";
    }
    if (pending) {
      return "saving";
    }
    return "saved";
  };

  const report = () => {
    const now = status();
    if (now !== reported) {
      reported = now;
      onStatus?.(now);
    }
  };

  const stopTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const finished = (entry: Entry, ok: boolean) => {
    if (disposed) return;
    inFlight--;
    if (entry === current) failed = !ok;
    if (!ok && entry === current) {
      // Keep the value pending so hide/pagehide and the next change resend it,
      // without retrying in a tight loop here.
      pending = true;
    }
    if (inFlight === 0 && overlapped) {
      overlapped = false;
      pending = true;
      stopTimer();
      sendIfFree();
      report();
      return;
    }
    if (departures.length > 0 || (timer === undefined && (ok || unsent))) {
      sendIfFree();
    }
    report();
  };

  const sendNow = (entry: Entry) => {
    if (entry === current) {
      pending = false;
      unsent = false;
    }
    inFlight++;
    const sent = send(entry.value).then(
      () => finished(entry, true),
      () => finished(entry, false),
    );
    active.add(sent);
    void sent.then(() => active.delete(sent));
  };

  const sendIfFree = () => {
    if (inFlight > 0) return;
    const entry = departures.shift() ?? (pending ? current : undefined);
    if (entry) sendNow(entry);
  };

  return {
    change(value) {
      current = { value };
      pending = true;
      unsent = true;
      stopTimer();
      timer = setTimeout(() => {
        timer = undefined;
        sendIfFree();
        report();
      }, delay);
      report();
    },
    depart() {
      if (!unsent || !current) return;
      stopTimer();
      departures.push(current);
      pending = false;
      unsent = false;
      sendIfFree();
      report();
    },
    async flush() {
      stopTimer();
      while (
        !disposed &&
        (unsent || departures.length > 0 || active.size > 0)
      ) {
        stopTimer();
        if (unsent || departures.length > 0) sendIfFree();
        await Promise.all(active);
      }
      report();
    },
    hidden() {
      if (timer === undefined && !pending) {
        return;
      }
      stopTimer();
      sendIfFree();
      report();
    },
    pagehide() {
      stopTimer();
      const entries = departures.splice(0);
      if (pending && current) entries.push(current);
      if (entries.length === 0) return;
      if (inFlight + entries.length > 1) {
        overlapped = true;
      }
      for (const entry of entries) sendNow(entry);
      report();
    },
    retry() {
      if (status() !== "failed") {
        return;
      }
      pending = true;
      sendIfFree();
      report();
    },
    status,
    dispose() {
      disposed = true;
      departures.length = 0;
      pending = false;
      stopTimer();
    },
  };
}
