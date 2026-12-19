import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect, type Page, type Worker } from "@playwright/test";
import { test as readerTest } from "./reader-book";

export const reviewWords = [
  "document",
  "one",
  "public",
  "domain",
  "filler",
  "paragraph",
  "target",
  "scroll",
  "enough",
];

// Executed in the isolated world before the extension's loader. Replies use
// the pinned ENX revision's BackgroundResponse contract.
function installMessageFixtures(words: string[]) {
  const runtime = (
    globalThis as unknown as {
      chrome: {
        runtime: {
          sendMessage: (
            message: { type: string; word?: string },
            callback?: (response: unknown) => void,
          ) => unknown;
        };
      };
    }
  ).chrome.runtime;
  const preference = { value: false, effective: false, editable: true };
  const counts = new Map<string, number>();
  const original = runtime.sendMessage.bind(runtime);
  runtime.sendMessage = (message, callback) => {
    let response: unknown;
    switch (message.type) {
      case "learningAccess":
        response = { success: true, access: "signed-in" };
        break;
      case "getReviewWords":
        response = {
          success: true,
          reviewWords: words.map((word) => [word, 1]),
        };
        break;
      case "getOneWord": {
        const word = message.word?.toLowerCase();
        response = {
          success: true,
          ecp: {
            Id: word,
            Key: word,
            English: word,
            Chinese: `Fixture definition for ${word}`,
            Pronunciation: "",
            LoadCount: 1,
            Known: false,
            WordType: 0,
          },
        };
        break;
      }
      case "getPreferences":
        response = {
          success: true,
          data: {
            aiWordFallback: preference,
            aiWordFallbackNoticeAck: preference,
          },
        };
        break;
      case "recordWordLookup":
        response = { success: true, queryCount: 2, known: false };
        break;
      case "shouldAutoEnable":
        response = { success: true, autoEnable: false };
        break;
      case "openReadingPosition":
        response = {
          ok: true,
          position: {
            sentence: "Document One",
            before: "",
            after: "",
            offset: 0,
            articleLength: 100,
            sourceUrl: location.href,
            title: document.title,
            occurredAt: 1,
          },
        };
        break;
      case "learningModeStatus":
      case "prefetchDefinitions":
      case "recordPageWordLookup":
      case "reportReadingProgress":
      case "recordReadingPosition":
      case "flushReadingPositions":
      case "submitPageReport":
      case "pinHintDismissed":
        response = { success: true };
        break;
      default:
        return original(message, callback);
    }
    const count = (counts.get(message.type) ?? 0) + 1;
    counts.set(message.type, count);
    document.documentElement.setAttribute(
      `data-enx-fixture-${message.type.toLowerCase()}`,
      String(count),
    );
    if (callback) queueMicrotask(() => callback(response));
    else return Promise.resolve(response);
  };
}

function installBootstrapFixture() {
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      method.toUpperCase() === "GET" &&
      url.origin === "https://rational-deer-4450.clerk.accounts.dev" &&
      ["/v1/environment", "/v1/client"].includes(url.pathname)
    ) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            errors: [{ message: "Offline authentication fixture" }],
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        ),
      );
    }

    return realFetch(input, init);
  };
}

type Manifest = {
  version: string;
  host_permissions: string[];
  background: { service_worker: string };
  content_scripts: { matches: string[]; js: string[] }[];
  web_accessible_resources: { matches: string[] }[];
};

async function copyExtension(destination: string) {
  const source = process.env.ENX_EXTENSION_DIR;
  if (!source || !path.isAbsolute(source))
    throw new Error(
      "Set ENX_EXTENSION_DIR to an absolute path to the unpacked ENX dist-e2e build (see docs/agents/enx-e2e.md)",
    );
  try {
    await cp(source, destination, { recursive: true });
    const manifestPath = path.join(destination, "manifest.json");
    const manifest: Manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const script = manifest.content_scripts.find(
      (script) => script.js.length > 0,
    );
    if (
      !script ||
      !manifest.background.service_worker ||
      !manifest.web_accessible_resources.length
    )
      throw new Error(
        "Missing content script, service worker or loader resources",
      );
    const match = "http://127.0.0.1/*";
    manifest.host_permissions.push(match);
    script.matches.push(match);
    script.js.unshift("tomeshelf-fixtures.js");
    for (const resource of manifest.web_accessible_resources)
      resource.matches.push(match);
    await writeFile(
      path.join(destination, "tomeshelf-fixtures.js"),
      `(${installMessageFixtures.toString()})(${JSON.stringify(reviewWords)});`,
    );
    // ENX warms its Clerk client during onInstalled. Answer that two service
    // endpoints before the real worker starts; the network guard still denies
    // every external tunnel, including other requests to this host.
    const workerPath = path.join(
      destination,
      manifest.background.service_worker,
    );
    const worker = await readFile(workerPath, "utf8");
    await writeFile(
      path.join(path.dirname(workerPath), "tomeshelf-bootstrap.js"),
      `(${installBootstrapFixture.toString()})();`,
    );
    await writeFile(
      workerPath,
      `import "./tomeshelf-bootstrap.js";\n${worker}`,
    );
    await writeFile(manifestPath, JSON.stringify(manifest));
    console.log(`ENX manifest version ${manifest.version}`);
  } catch (error) {
    throw new Error(
      `Invalid ENX_EXTENSION_DIR (${source}); build with pnpm build:e2e.`,
      { cause: error },
    );
  }
}

// Never forwards requests. Chromium bypasses this proxy only for the reader.
async function startGuard() {
  const unexpected: string[] = [];
  const proxy = createServer((req, res) => {
    if (
      req.method === "GET" &&
      req.url === "http://localhost:3000/welcome?src=install"
    ) {
      res
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<html><body>Offline ENX welcome</body></html>");
      return;
    }
    if (
      req.method === "GET" &&
      req.url === "http://localhost:3000/favicon.ico"
    ) {
      res.writeHead(204).end();
      return;
    }
    unexpected.push(req.url ?? "missing URL");
    res.destroy();
  });
  proxy.on("connect", (req, socket) => {
    unexpected.push(`CONNECT ${req.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  const address = proxy.address();
  if (!address || typeof address === "string")
    throw new Error("Missing proxy address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    unexpected,
    close: () => {
      proxy.closeAllConnections();
      return new Promise<void>((resolve, reject) =>
        proxy.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

type Enx = {
  worker: Worker;
  unexpected: string[];
  enable: (page: Page) => Promise<void>;
};
export const test = readerTest.extend<{ enx: Enx }>({
  context: async ({ server }, use) => {
    const temp = await mkdtemp(path.join(tmpdir(), "tomeshelf-enx-"));
    try {
      const extension = path.join(temp, "extension");
      await copyExtension(extension);
      const guard = await startGuard();
      try {
        const context = await chromium.launchPersistentContext(
          path.join(temp, "profile"),
          {
            channel: "chromium",
            headless: true,
            baseURL: server.url,
            viewport: { width: 1000, height: 700 },
            args: [
              `--proxy-server=${guard.url}`,
              `--proxy-bypass-list=<-loopback>;${new URL(server.url).host}`,
              `--disable-extensions-except=${extension}`,
              `--load-extension=${extension}`,
              "--disable-quic",
              "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
              "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ],
          },
        );
        guards.set(context, guard.unexpected);
        try {
          await use(context);
        } finally {
          await context.close();
        }
        expect(guard.unexpected, "Unexpected Chromium traffic").toEqual([]);
      } finally {
        await guard.close();
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
  enx: async ({ context }, use) => {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    const unexpected = guards.get(context);
    if (!unexpected) throw new Error("Network guard missing");
    await use({
      worker,
      unexpected,
      enable: async (page) => {
        await expect
          .poll(async () =>
            worker.evaluate(async (url) => {
              const chrome = (
                globalThis as unknown as {
                  chrome: {
                    tabs: {
                      query: (
                        query: object,
                      ) => Promise<{ id: number; url: string }[]>;
                      sendMessage: (
                        id: number,
                        message: object,
                      ) => Promise<unknown>;
                    };
                  };
                }
              ).chrome;
              const tab = (await chrome.tabs.query({})).find(
                (tab) => tab.url === url,
              );
              if (!tab) return null;
              try {
                return await chrome.tabs.sendMessage(tab.id, {
                  action: "enxRun",
                });
              } catch {
                return null;
              }
            }, page.url()),
          )
          .toMatchObject({ success: true });
      },
    });
  },
});
const guards = new WeakMap<object, string[]>();
