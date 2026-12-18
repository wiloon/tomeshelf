# ReadiumCSS default module

The two upstream files in this directory come from [ReadiumCSS v2.0.5](https://github.com/readium/css/tree/v2.0.5), specifically `css/dist/ReadiumCSS-default.css` and `LICENSE` (renamed `LICENSE.txt`). They are vendored verbatim under the BSD 3-Clause license. The build needs no download of these files.

`task build:web` runs the adapter in `web/readiumcss.ts` and emits `web/dist/readiumcss/default.css` and `LICENSE.txt`. The normal binary embeds both. The stylesheet is available at `/readiumcss/default.css`; the app loads it in the built binary and Vite development server, after Tailwind’s layers.

The adapter keeps namespace declarations at stylesheet level, maps standalone document roots to `:scope`, and wraps the flat rules in `@scope (#tomeshelf-content)` inside `@layer readiumcss`. Global at-rules and unfamiliar selector syntax fail the build. Normal unlayered Tomeshelf declarations win over this layer; important declarations reverse layer precedence. The pinned default contains no important declarations. The before/after modules are excluded because they own document-wide layout.

To update the pin, download the same two files from the new release tag, review their diff and license, update the tag here and the SHA-256 digest in `web/readiumcss.ts` (`sha256sum web/vendor/readiumcss/ReadiumCSS-default.css`). Review any new selectors, at-rules and important declarations before adapting them. Run `task build:web` to regenerate and `task e2e -- e2e/readiumcss.spec.ts e2e/contract.spec.ts e2e/reader.spec.ts e2e/pages.spec.ts` to verify the served asset and reader behavior. Update the browser test's expected release and rule count after reviewing the changes.
