# Offline ENX compatibility smoke tests

The normal Playwright suite needs no ENX checkout. The optional suite loads
an unpacked E2E build of ENX into full Chromium, using the normally built
Tomeshelf binary and the CC0 `reader.epub` fixture. Install Tomeshelf's
Playwright Chromium first (`cd web && pnpm exec playwright install chromium`).

## Build the extension

The smoke fixtures target the ENX revision used in the ReadiumCSS experiment:

- Source revision `b779a4e5a0c88105b0166bd0839f587aa379b726`
- `git describe --tags --long --match 'chrome-v*'`: `chrome-v0.7.0-596-gb779a4e`
- Manifest version `0.7.0.596`

Use a clean temporary clone of the whole ENX repository (on SER8 the local
repository is `/home/wiloon/baton/repos/wiloon/enx`). A regular clone keeps the
history and tags used by `scripts/version.mjs`. Use the pinned checkout's
Node and pnpm toolchain, tracked development defaults and lockfile. The clean
environment excludes inherited Vite, Clerk and build overrides, and the clone
excludes local `.env.local` and `.env.development.local` files.

```sh
enx_checkout=$(mktemp -d)
git clone --no-hardlinks /home/wiloon/baton/repos/wiloon/enx "$enx_checkout/enx"
git -C "$enx_checkout/enx" checkout --detach b779a4e5a0c88105b0166bd0839f587aa379b726
git -C "$enx_checkout/enx" rev-parse HEAD
git -C "$enx_checkout/enx" describe --tags --long --match 'chrome-v*'
cd "$enx_checkout/enx/enx-chrome"
env -i PATH="$PATH" HOME="$HOME" pnpm install --frozen-lockfile
env -i PATH="$PATH" HOME="$HOME" pnpm build:e2e
node scripts/version.mjs
node -p 'require("./dist-e2e/manifest.json").version'
```

The last two commands must both print `0.7.0.596`. Record the full revision,
describe output and manifest version when updating the fixture to a different
ENX revision. A fallback version from a checkout without Git metadata is
insufficient.

## Run

From the Tomeshelf repository root:

```sh
ENX_EXTENSION_DIR="$enx_checkout/enx/enx-chrome/dist-e2e" task e2e:enx
```

An explicit run requires an absolute path to the built extension. The fixture
copies the artifact and creates a fresh persistent profile per test, adding a
reader-origin content-script match and a message shim before the actual loader.
The extension's real learning-mode tab message, highlight ranges, click handler
and popover run against the reader. The fixture answers review-list, session,
preferences, dictionary and reporting messages. Counts on the reader document
establish their use. The source checkout and supplied extension stay intact.

The recording proxy starts before Chromium does. Only the exact reader address
bypasses it. The proxy serves the installation welcome page and its favicon
from local canned responses. A worker fetch fixture simulates an unavailable
Clerk `/v1/environment` and `/v1/client` endpoints at startup. All other traffic through the proxy
is denied and recorded, including HTTPS CONNECT requests. The guard test sends
unexpected HTTP and HTTPS requests from the real worker, including one to the
authentication host. Each smoke test asserts no unexpected requests. No live
session or dictionary service is used.

The test closes the browser and proxy and deletes the copied extension and
profile on teardown. The temporary source clone is yours to remove after use.
