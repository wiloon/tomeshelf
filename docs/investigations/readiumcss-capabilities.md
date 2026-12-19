# Remaining ReadiumCSS capabilities after #217

Assessment for #218, at Tomeshelf base `528b583`. These are proposals for owner review. No experiment, browser result, new setting or issue authorization is implied by this assessment.

Owner follow-up (#219): horizontal writing only; vertical writing is out of scope. The optional capabilities are now tracked at P3 in #248. See the [pagination investigation](readiumcss-pagination.md) for the decision to retain existing pagination and the remaining horizontal RTL geometry question.

## Sources

Downloaded the [v2.0.5 tag archive](https://github.com/readium/css/archive/refs/tags/v2.0.5.tar.gz) into temporary storage. SHA-256: `4f5e4b7a83869e1937d870e0556408a789c260cdfbd0523a71a415f0c062f4bd`. All upstream paths below refer to the extracted [v2.0.5 tree](https://github.com/readium/css/tree/v2.0.5). No source-access gaps.

| Archive path under `css/dist/` | SHA-256 |
| --- | --- |
| `ReadiumCSS-default.css` (D) | `80875dbed954bd78029ffd5c42d5dcc674ec5c9f2081c8dfc1e2d6407d0a2ad5` |
| `ReadiumCSS-before.css` (B) | `4781b2559735847dcf8a57c771e21c276137b1b9f6ceca919d41e8e06fbd6a39` |
| `ReadiumCSS-after.css` (A) | `b5bccc8213e16211cf1303469925c6feebc0e1eecb0c5d0bedb6a29000614f4f` |

D and B match the vendored bytes. Also inspected the three corresponding modules in each of `css/dist/rtl/`, `css/dist/cjk-horizontal/` and `css/dist/cjk-vertical/` and the source settings matrix `css/vars/settings.json`. The settings documentation references in the inventory are files in the same archive under `docs/`:

- [CSS12-user_prefs.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS12-user_prefs.md) describes activation by root style variables, flags, values and language exceptions.
- [CSS13-a11y_settings_baseline.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS13-a11y_settings_baseline.md) distinguishes available settings and proposed accessibility features.
- [CSS14-user_settings_recs.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS14-user_settings_recs.md) explains override conflicts and user intent.
- [CSS09-default_fonts.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS09-default_fonts.md), [CSS16-internationalization.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS16-internationalization.md) and [CSS17-i18n_typography.md](https://github.com/readium/css/blob/v2.0.5/docs/CSS17-i18n_typography.md) cover font stacks, publication metadata, language-specific controls and script typography.

## Integrated reader

[Vendor README](../../web/vendor/readiumcss/README.md) and [adapter](../../web/readiumcss.ts) describe the boundary. `scopeDefault` wraps flat rules in `@scope (#tomeshelf-content)` and `@layer readiumcss`; `scopeBefore` verifies the pin and extracts four declarations (pre wrapping, explicit German hyphen glyph, heading hyphen suppression and heading break avoidance). A is absent from the build. Its document-root selectors, zoom, page geometry and important declarations are unsuitable for wholesale inclusion. Important declarations in the upstream layer can beat Tomeshelf's normal semantic rules.

[ReaderPage and article lifecycle](../../web/src/reader.tsx) call `renderDocument` in [navigator.ts](../../web/src/navigator.ts), which drops publisher styles, sanitizes through DOMPurify/Trusted Types, then numbers the blocks. Document root metadata is lost, although the explicit German descendant language is covered by [readiumcss.spec.ts](../../web/e2e/readiumcss.spec.ts). [index.css](../../web/src/index.css) aliases size, family and link colors, retains local line heights and theme, sets a paragraph gap, styles semantic EPUB content, and owns column geometry and spread-start marker rules. [settings.tsx](../../web/src/settings.tsx) defines the existing controls, `applyToPage`, `clearFromPage` and `changesLayout`; Reader invokes the pages controller's relayout or scroll restoration on geometry changes.

## Inventory and disposition

Paths D, B and A refer to the exact files in the digest table. CSS documentation numbers refer to the linked files above. Each recommendation is conditional on the regression gate below.

| Capability | Pinned upstream implementation and guidance | Current reader, gap and recommendation |
| --- | --- | --- |
| Paragraph spacing | D `p` uses `--RS__paraSpacing:0` on both vertical margins; A `--USER__paraSpacing` overrides both with important declarations. CSS12 suggests 0–2rem; CSS14 discusses combined paragraph formatting. | `index.css` sets the D alias to 1em, table cells reset margins and pages remove margin at spread start. No control exists. First supported increment: use the existing D alias for ordinary prose with a bounded spacing choice (drafts A–C). Preserve stanza gaps and page-top behavior. |
| Paragraph indentation | D `--RS__paraIndent:1em`, zero after headings/hr; A `--USER__paraIndent` excludes quotes/captions/header-like paragraphs but resets descendant indentation. CSS12 range 0–3rem, CSS14 paragraph formatting. | D already active; local poetry, tables, image paragraphs and marker-interrupted adjacency in `index.css` need their exceptions. Experiment D before introducing a setting; copying A's descendant reset would damage hanging indents. |
| Alignment | A `--USER__textAlign` applies to root/body, prose, li and dd, excluding some semantic paragraphs; CSS12 start/justify and CSS14 preserve explicit alignment. | No setting in `SettingsPanel`; local figure centering, cell and poem alignment and letter/epigraph rules must remain. Experiment E with ordinary Latin prose only; justify may worsen spacing without hyphenation. |
| Hyphenation | B body glyph and line-limit, exclusions for headings, code, captions etc.; A `--USER__bodyHyphens` auto/none applied broadly. CSS12 warns of incomplete Blink automatic hyphenation, CSS14 couples it with justification. | Only two selected B hyphen rules; `index.css` retains overflow wrapping. Document lang prerequisite F; browser experiment G must measure actual breaks before offering auto; avoid text-changing JS polyfills. |
| Word spacing | A `--USER__wordSpacing` on headings and body-copy elements, CSS12 0–1rem, CSS14 enforce for body copy; no matching D default. | No setting; `changesLayout` currently omits it. Experiment H to assess line wraps and semantic exclusions. Disable for CJK and conservatively for RTL per CSS12 language guidance (RTL A actually includes it, unlike the prose guidance). |
| Letter spacing | A `--USER__letterSpacing` same element set, CSS12 0–0.5rem, CSS14 body-copy override. | No setting; `index.css` has local typography. Experiment I with Latin only, preserve Arabic shaping and defer Japanese applicability to a language-specific experiment. RTL distribution omits this control. |
| Ligatures | B code/var `none`, `:lang(ar)` common-ligatures; A `--USER__ligatures` none/common-ligatures forces inheritance. CSS12/14 and CSS17 discuss script-specific shaping. | No explicit control or selected B rule. Experiment J for Latin optional ligatures; retain code behavior and required script shaping. Defer Arabic/Persian user override until shaping is independently verified. |
| Accessibility settings | D sub/sup sizing; A custom background/text/link/visited/selection colors, `--USER__fontSize`, `--USER__lineHeight`, `--USER__fontFamily`, `--USER__a11yNormalize` (flag `readium-a11y-on`), font weight/width/optical sizing, image blend/darken/invert. CSS13 baseline also discusses focus, OS settings and candidate features; CSS12 flags and variables. | Themes, size, line height and font choice already exist in `settings.tsx` and local CSS. Keep local geometry, contrast and links. Spacing/alignment experiments above offer smaller accessibility increments. Experiment K for normalization, where indiscriminate removal of visual emphasis/decoration and changing sub/sup may erase useful visual meaning. Defer custom palette/selection, variable axes and image filters pending distinct user needs and contrast/legibility verification. Focus outline, image removal, OS adaptation and motion are separate accessibility concerns; CSS13 does not establish that A implements every proposed feature. |
| Language-specific font lists | B `--RS__*-baseFontFamily`, `--RS__*-lineHeightCompensation`, Japanese horizontal/vertical serif and sans stacks; D comp family; A `--USER__fontFamily`. CSS09 stacks, CSS12 language-specific UI, CSS16 metadata. | `fontFamilyStack` offers default, Literata, Charter and Source Serif 4 globally, with article alias overriding base. No automatic language stack or per-language list. F then experiment L with Arabic/Japanese as first samples; preserve explicitly chosen fonts and locally available fallbacks. Publisher-font option from upstream is incompatible with current stylesheet policy. |
| Inline RTL | B Arabic ligatures and language stacks; RTL D has justify/right alignment; RTL A supports alignment and ligatures but omits letter-spacing and hyphens. CSS16/17 direction, joining, mixed directions. | Descendant markup passes sanitizer; no RTL-specific integration. Experiment M for explicitly marked embedded Arabic/Hebrew runs inside LTR documents, leave article direction and page progression alone. |
| RTL document direction | RTL D/B/A plus CSS16's OPF page-progression-direction and `dir` guidance. | `spread-layout.ts` uses left-relative geometry and `article.scrollLeft = col * colStep`; `pages-controller.ts` and `position.ts` derive progression from positive horizontal offsets. Article RTL can reverse columns and invalidate these. Defer to #219; no document direction switch here. |
| Horizontal CJK | B `:lang(ja/zh/ko)` strict line break, ruby features and language stacks; cjk-horizontal D justified text and dot emphasis; A `--USER__letterSpacing`, `readium-noRuby-on` hides rt/rp. CSS12/16/17 distinguish language restrictions. | No specialized variants; existing `overflow-wrap`, font alias and marker geometry need testing. F then experiment N for strict line breaking only, followed by separate ruby/emphasis experiment O. Keep ruby text/DOM; hiding annotations is a distinct future preference. |
| Vertical CJK | cjk-vertical D sesame emphasis, vertical defaults; A sets vertical-rl/lr and changes layout; B ruby and glyph rules. CSS16/17 writing mode guidance; CSS12 disables column count and several horizontal controls. | Article pages and scroll use horizontal writing assumptions, including line rectangles, marker insertion and progress. The owner excluded vertical writing from product scope (#219). |

The pinned settings matrix disables hyphenation, a11y normalization and letter spacing in RTL, and disables alignment, hyphenation, normalization, ligatures, indent and word spacing for CJK (vertical also disables column count). It adds ruby visibility in CJK. Where CSS12 prose and generated modules differ, use the stricter restriction until verified.

## Verification contract for future drafts

Include this section (and the settings compatibility section where applicable) in each issue body when filing. Each draft below invokes it as part of its acceptance. Use [ADR-0016](../adr/0016-adopt-scoped-readiumcss.md), [ADR-0006](../adr/0006-dom-contract-for-reading-extensions.md), [ADR-0005](../adr/0005-reading-position-is-a-readium-locator.md), [ADR-0010](../adr/0010-paginated-reading-with-css-columns.md) and [ADR-0011](../adr/0011-private-and-public-instances.md).

- For CSS, vendor only needed upstream source files verbatim with license and digest, extract reviewed selectors/declarations reproducibly in `web/readiumcss.ts`, scope to the article, and keep normal local semantic overrides effective. Prefer existing D variable aliases where possible. Avoid global/root style-substring selectors, arbitrary book CSS, broad important overrides and any Readium layout, viewport or zoom rules.
- Production seam: import a hand-made CC0 EPUB using the built private-instance binary and open via `ReaderPage` → `renderDocument`. Compare baseline and candidate at 375px and desktop width in pages and scroll layouts. Assert the declared computed style and browser geometry, unchanged article textContent, numbered blocks and contract meta tags, no iframe/shadow root, no publisher stylesheet or inline style. Exercise headings, ordinary prose, links, lists, wide pre/table, figures, Standard Ebooks poetry with hanging indent, letters and epigraphs. Assert no unintended clipping or horizontal document overflow and no changes to surrounding app style on navigation away.
- Turn forward/back, follow a contents link, select/click a reading mark, re-layout and reopen from a saved position. Assert the anchored character and reading mark resolve, text and at most one empty spread marker remain intact, and re-layout alone does not save a move. Use `web/e2e/{contract,reader,pages,position,reading-mark,readiumcss}.spec.ts` as existing regression entry points.
- ADR-0011 boundary: candidates must add no book bytes, title, file name or text to any request, including settings and position saves. Verify against the existing private-instance requests with fixtures containing no private books. No remote font downloads, telemetry or external dictionary calls.
- Real extension gate: follow [ENX offline smoke instructions](../agents/enx-e2e.md), clean temporary clone at `b779a4e5a0c88105b0166bd0839f587aa379b726`, describe `chrome-v0.7.0-596-gb779a4e`, script and manifest version `0.7.0.596`, clean pinned toolchain and build `pnpm build:e2e`. Run `ENX_EXTENSION_DIR=<absolute dist-e2e path> task e2e:enx` (real Chromium, real extension code with local message fixtures). In both layouts use fixture review words in affected prose, enable learning mode, verify actual underline ranges match visible text and caret hit, click for the expected fixture definition in an anchored, in-viewport popover, dismiss and recheck after a turn/scroll and relayout. Extend `web/e2e/enx.smoke.ts` if the existing fixture misses the candidate. Include the recording proxy/worker guard rejecting unexpected HTTP and HTTPS CONNECT, local canned welcome and Clerk failure fixtures, zero unexpected traffic. A simulated extension or jsdom cannot settle these checks.
- For each experiment use a temporary local developer switch default off, scoped to this reader and candidate; no saved preference or API field. Off must match baseline after toggling, reload and leaving the reader. Run the above gate with off/on. Record browser version, fixture/license, computed values, range rectangles/screenshots, position and ENX results in the experiment report. Review immediately at the experiment's completion before authorization of a feature; proceed only when its own measurable criterion and the entire gate pass, otherwise record failing cases and defer. Remove the temporary switch with the experiment code (throwaway branch); a later production feature is separately scoped and authorized. No pagination implementation is part of any experiment.

Public-instance verification becomes runnable after #73, #74 and #76 deliver the public reader: import through browser storage and the browser Streamer, then capture requests to confirm no book bytes, title, file name or text reach the server, including during settings and text-free position saves. ADR-0011 remains a design constraint for all drafts A–O. The public import and capture are future coverage outside their acceptance criteria.

## Settings compatibility for any eventual persistent setting

`internal/server/settings.go` uses pointer fields in `settingsJSON`, `validSettings` demands the complete existing settings object and `putSettings` calls `DisallowUnknownFields` then `SaveReadingSettings`. `internal/store/queries.sql` upserts all existing columns. `web/src/settings.tsx` fetches JSON into state and serializes the entire object with keepalive through `createSaveQueue`; existing controls spread state into new objects. Adding a field to GET alone causes older clients to echo it; adding a required field to PUT rejects older clients, and defaulting omitted fields on write could erase newer selections. A new client against an old binary cannot send unknown fields.

Recommended first expansion is a separate authenticated per-setting resource, starting with paragraph spacing only (drafts A–C). Keep the existing GET/PUT response and validation shape; store the new preference in an independent user-keyed table, with atomic update for that field and cascade on user deletion. Old binaries can continue writing existing settings without touching the table. Missing row means current behavior. Verify old-binary startup with the additive migration under the existing goose provider in `internal/store/store.go:migrate` before authorizing migration B; if rollback startup fails, resolve that compatibility in A. Never write a default solely because a fetch failed or a field is absent. New client detects unsupported resource (404) and uses existing behavior, hides/disables control and sends no new field to legacy PUT. Other HTTP errors surface through the save status/retry path. Rollback retains stored value and old behavior until compatible code returns. Existing clients can save the full old object concurrently with new saves without lost values; separate field writes avoid read/modify/write races. Use existing session/CSRF conventions and per-user isolation. No new book metadata is sent.

Expansion A can ship alone; migration B/C only after A. Keep both endpoints permanently while existing clients use the original endpoint; there is no obsolete form to contract in this design. If a future consolidation is proposed, first expand support for both forms, migrate every caller and wait for deployed older clients to age out before a separate contract issue. Never delete stored preferences during binary rollback. Other settings require their own expansion and caller migration after experiments, with an explicit absent-value default given below; no speculative shared settings framework or multiple settings in one issue.

## Draft issue bodies for owner review

Each titled subsection is one candidate issue. The verification contract is incorporated in all reader-facing drafts and the settings compatibility section in A–C. Experiment drafts are independently releasable as investigation reports, with throwaway code only. Each future implementation is budgeted for roughly 400 changed lines or less; split with the owner before dispatch if a module or size limit is exceeded. A–C deliberately split persistence, layout wiring and UI. No GitHub issues have been created.

### A. Expand storage and API for paragraph spacing

## Change

Provide an authenticated GET/PUT `/api/settings/paragraph-spacing` resource with a single enum value `default`, `compact` or `wide`, corresponding to D's `--RS__paraSpacing` (1em, 0.5em, 1.5em). Follow the settings compatibility contract above. Store independently of existing settings. Existing rows and endpoint shapes stay compatible.

## Acceptance

- [ ] Through the production HTTP handlers, absent preference reads default; valid selections round-trip, invalid/missing/unknown fields fail without mutation, and unauthenticated or other-user access cannot disclose/change preferences.
- [ ] Through the old settings GET/PUT handlers and new endpoint, alternating and concurrent writes preserve both values; legacy response shape and validation remain identical.
- [ ] Upgrade a database with existing users/settings, write the new value, run the previous binary against it and save old settings, then return to the new binary and read the original preference. Verify user deletion removes the preference.
- [ ] The new private-instance endpoint exposes only the user's enum and requires no book input. No reader, DOM or rendering behavior changes.

## Touches

- `internal/server` (routes, authenticated validation and tests)
- `internal/store` (migration, queries, generated code and tests)

<!-- baton-author: vendor=openai model=gpt-6 -->

### B. Apply paragraph spacing to the reader

Blocked by A.

## Change

Read the new paragraph spacing resource through the app-level `SettingsProvider`, with missing resource/row selecting today's 1em gap. Apply D's `--RS__paraSpacing` via an article-local ordinary-prose alias; keep stanza, table, media and marker exceptions. Use `changesLayout` and `ReaderPage` restoration to preserve the reading position. No UI control yet. Follow settings compatibility and verification contracts.

## Acceptance

- [ ] On the production reader, preseed compact/wide via A; computed ordinary paragraph margins become 0.5em/1.5em, with default 1em; stanza, table and marker-top styles retain baseline geometry.
- [ ] Reenter the reader and switch layouts; the saved character resolves in both. Run the verification contract including real ENX on the private instance.
- [ ] Old API 404 uses baseline without a legacy write; failed fetch leaves the saved preference untouched; old client writes preserve the enum. Leaving the reader clears candidate styling.

## Touches

- `web/src/settings.tsx` (load and layout comparison)
- `web/src/index.css` (scoped variable and exceptions)
- `web/e2e` (regression)

<!-- baton-author: vendor=openai model=gpt-6 -->

### C. Expose paragraph spacing in reading settings

Blocked by B.

## Change

Expose default/compact/wide in `SettingsPanel`. Save through a separate queue/resource from A, using B's layout handling. Use the settings compatibility and verification contracts; unsupported server hides the control. Retain selection on reload and across devices.

## Acceptance

- [ ] Through the real SettingsPanel choose each value; ordinary-prose margins change immediately as in B and the chosen enum survives reload and a second session.
- [ ] Simulated failed new-resource save provides retry and preserves pending choice; rapid changes and old endpoint saves cannot erase the latest preference. Old server 404 keeps baseline and receives only legacy settings.
- [ ] Verify the full reader gate on a live change, including restore, semantic exceptions and real ENX in pages/scroll.

## Touches

- `web/src/settings.tsx` (control, separate save queue)
- `web/e2e` (settings and reader regression)

<!-- baton-author: vendor=openai model=gpt-6 -->

### D. Experiment with ordinary paragraph indentation

## Change

Use D's `--RS__paraIndent` and A's prose exclusions as guidance. In the production article experiment with 0 and 2em; off keeps 1em. Preserve zero indent after headings/hr even across the spread marker, image paragraphs, and local poetry/table exceptions.

## Acceptance

- [ ] Report computed first-line indent for each value and exceptions, including mid-paragraph and block-start page turns; proceed only when every expected indent matches and the entire verification contract passes.
- [ ] Report the off/on comparison and owner review point per the experiment contract. Future persistence defaults to existing 1em and requires its own A/B/C-style expansion/migration.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### E. Experiment with Latin prose justification

## Change

Adapt A's `--USER__textAlign` declaration for ordinary Latin paragraphs only, using start versus justify; exclude poems, letters, epigraphs, headings, tables and captions. Leave other scripts and root direction alone.

## Acceptance

- [ ] Through the reader gate measure non-final line edges and interword gaps in a CC0 Latin passage; proceed when justified non-final lines reach both paragraph edges within 2px and no word gap exceeds three times its baseline size at either width.
- [ ] Report off/on results and semantic exclusions using the experiment contract. Future absent setting keeps inherited current alignment; no saved values in experiment.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### F. Preserve document language in the Navigator

## Change

CSS16 requires document language before applying B language selectors. Propagate validated document html/body lang or xml:lang to the existing article, preferring body metadata and preserving descendant overrides. Use an inert metadata parse within the existing trusted sanitizing path; never insert unsanitized nodes or attributes. In absence of valid language use an empty article `lang` to represent unknown, avoiding the English app root as a book-language signal. Use a local off/on experiment first because browser language affects rendering.

## Acceptance

- [ ] Through EPUB import and `renderDocument`, open German, Japanese, mixed-language and missing/invalid metadata documents in succession; assert article language and descendant override matches expected `:lang()`, clears previous language, and app root remains English.
- [ ] Malicious metadata cannot supply CSS, event handlers or contract attributes. No new book network data. Proceed only when language selectors match all marked fixture runs and the full verification contract passes with both layouts; report switch and review results.

## Touches

- `web/src/navigator.ts`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### G. Experiment with automatic hyphenation

Blocked by a production language propagation issue authorized after F.

## Change

Select A's `--USER__bodyHyphens` auto/none for marked Latin ordinary prose, retain B heading and code exclusions and existing overflow wrap. Use German and English CC0 long-word fixtures, including discretionary hyphens. No JS text mutation.

## Acceptance

- [ ] In built Chromium, measure actual intra-word breaks (range rectangles and visible hyphen screenshots). Proceed only if auto produces at least one dictionary break in each declared supported language that none suppresses, with no heading/code break and no clipped word. Record unavailable dictionaries/browser cases as deferred.
- [ ] Run full experiment contract. Future absent preference preserves browser's current manual behavior and existing B rules; only independently validated language/browser combinations may be offered.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### H. Experiment with Latin word spacing

## Change

Apply the A `--USER__wordSpacing` declaration (0.125rem extra) to ordinary Latin prose only; exclude code, poetry and complex-script text.

## Acceptance

- [ ] Measure adjacent word ranges within the same line in both layouts; proceed if their gap increases by the computed extra spacing within 1px, exclusions stay at baseline and no words clip.
- [ ] Run full experiment contract. Future default preserves normal spacing; no saved preference now.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### I. Experiment with Latin letter spacing

## Change

Apply A's `--USER__letterSpacing` (0.05rem extra) to marked Latin prose, keeping joining scripts and code excluded. Use a fixture with ligature candidates and accented letters.

## Acceptance

- [ ] Measure glyph range widths in a simple Latin word and check screenshots for combining marks. Proceed when the computed spacing increases and the word width increases by the expected letter-spacing contribution within 1px per glyph, with no clipped or separated combining marks, exclusions unchanged.
- [ ] Run full experiment contract. Future default preserves normal spacing; defer Japanese-specific applicability until separate scope.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### J. Experiment with optional Latin ligatures

## Change

Adapt A's `--USER__ligatures` none/common-ligatures on marked Latin prose; retain B's intent for code/var and Arabic common ligatures. Test a locally available font with known fi/fl ligatures, with mixed Arabic and Latin passages.

## Acceptance

- [ ] Compare computed variant and glyph-range screenshots for fi/fl at large size; proceed only when the optional ligature visibly changes in the supported font, code and Arabic joining stay baseline, and text offsets are preserved.
- [ ] Run full experiment contract including ENX click across ligature ranges. Future absent selection preserves normal shaping; Arabic/Persian override remains deferred.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### K. Experiment with accessibility normalization

## Change

Trial the A `readium-a11y-on` font-style normalization on ordinary Latin prose only, leaving links, emphasis carrying meaning, code and sub/sup intact. Compare the upstream broad selector with a narrower adapted declaration on CC0 prose including presentational italics and semantic em, strong and formulas. This is an experiment for a single visual normalization behavior; broader color, font axes and image settings remain deferred.

## Acceptance

- [ ] Compute normal versus italic font-style on presentational text, check semantic emphasis remains distinguishable and links remain underlined/focusable. Proceed only if all marked presentational samples normalize without losing any semantic distinction or clipping.
- [ ] Report full experiment contract. Future absent flag is off. If semantics cannot be distinguished reliably using sanitized markup, defer normalization and keep existing typography.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### L. Experiment with language-dependent default font stacks

Blocked by production language propagation after F.

## Change

Extract B's Arabic and Japanese horizontal base font stacks (CSS09), test them under an explicit language selector and only with Default selected; compare language-specific native system choices. No remote fonts, no persistent list yet. Explicit existing Literata/Charter/Source Serif 4 selections and Latin fallback remain as today.

## Acceptance

- [ ] At the production reader, verify selected computed stack and available actual glyphs for marked Arabic/Japanese and mixed Latin; record actual platform fonts (Chromium platform-font inspection) and line boxes. Proceed only if every sample renders without missing glyphs or clipping and at least one native stack improves correct glyph selection over baseline, with explicit choices unaffected.
- [ ] Full experiment contract. Later language-specific font list requires its own settings expansion for new IDs to avoid old server enum rejection; default for absent language choice inherits existing saved global font, and older writes must preserve per-language choices.

## Touches

- `web/readiumcss.ts` (temporary pinned extraction of B declarations)
- `web/src/index.css`
- `web/e2e` (experiment report attached to the issue)

<!-- baton-author: vendor=openai model=gpt-6 -->

### M. Experiment with embedded RTL runs

## Change

Use B's Arabic ligature rule and CSS17's shaping guidance on explicitly marked inline Arabic/Hebrew text inside LTR paragraphs. Use existing sanitized dir/lang markup, keeping article direction LTR and writing mode horizontal. Compare joined text, punctuation and numbers. Document RTL and page progression are deferred to #219.

## Acceptance

- [ ] Through imported mixed-direction fixtures, check computed inline direction and joining, visual order of numbers/punctuation via screenshots and range rectangles, and that article scroll offsets stay nonnegative. Proceed only if the expected bidi order and shaping match all samples and the verification contract passes.
- [ ] Check ENX on adjacent Latin review words and selection across bidi text in both layouts. Record off/on comparison and review result; no persistent setting.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### N. Experiment with horizontal CJK line breaking

Blocked by production language propagation after F.

## Change

Select B's strict line-break declaration for marked Japanese, Chinese and Korean horizontal prose. Compare punctuation at line starts/ends and Latin mixed text in the reader, leaving writing mode, article progression and local overflow policy intact.

## Acceptance

- [ ] Measure browser range line membership on CC0 samples with opening and closing punctuation; proceed only if candidate eliminates prohibited start/end breaks in all targeted samples at both widths without overflow or changing Latin line-break rules.
- [ ] Run full experiment contract, with review words in adjacent Latin text. No persistent setting; vertical writing is out of scope.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

### O. Experiment with horizontal Japanese ruby and emphasis

Blocked by production language propagation after F.

## Change

Select B's `rt` ruby font variant and cjk-horizontal D's dot emphasis for explicitly marked Japanese emphasis; test one ruby-bearing and emphasized CC0 passage. Keep annotation text visible and selectable as today. Treat A's noRuby flag as a deferred user preference requiring separate verification and settings migration (absent value shows annotations).

## Acceptance

- [ ] Through the reader compare ruby base and annotation rectangles and emphasis screenshots; proceed only if no annotation or dot overlaps neighboring lines or clips at spread edges, semantic emphasis remains recognizable, and textContent and numbering match baseline.
- [ ] Run full experiment contract including adjacent Latin ENX review words and selection of annotated text; record results for review. No writing-mode or persistent settings change.

## Touches

- `web/src/index.css`
- `web/e2e`
- `docs/investigations`

<!-- baton-author: vendor=openai model=gpt-6 -->

## Deferred experiment candidates

These are conditional experiment plans, not implementation drafts. Each uses the same off-by-default switch, CC0 fixture, production ReaderPage seam, pages/scroll matrix, regression and real ENX gate, and completion review described above. No preference is saved during the trial. Scope and authorize each separately if the owner identifies a need.

| Candidate | Smallest trial and proceed/defer criterion |
| --- | --- |
| Custom colors and selection (A) | Try a single locally chosen high-contrast foreground/background pair and selection pair on the existing theme, with links, SVG text and highlighted words. Require measured 4.5:1 contrast for normal text and visible selection, focus and underline; otherwise defer. Existing theme remains the absent-value behavior; colors must be validated values in a separate resource before UI migration. |
| Accessibility typeface choice (B/A, CSS13) | Compare one locally installed sans face with the existing stack, including bold/italic, text metrics and lookup hit targets. Proceed only if all fixture glyphs render without clipping and the requested face is actually selected; owner evaluates usefulness before adding a preference. Absent selection keeps current family. |
| Variable font axes (A, CSS12) | One axis per trial on a locally bundled font supporting that axis, verify browser platform font and changed glyph metrics or visible weight, preserved strong/emphasis and no layout regression. Absent value leaves that axis at current browser behavior. |
| Image filters (A) | One filter per trial on CC0 illustrations and grayscale text images, verify computed filter and screenshot readability, media bounds and surrounding text contrast; defer if any embedded text becomes unreadable. Default off. |
| Ruby visibility (CJK A) | After O succeeds, trial hiding only rt/rp with `readium-noRuby-on`; verify annotation text remains in DOM and number/offsets unchanged, accessible speech and selection still coherent, no false ENX ranges. Default shows ruby. |
| RTL ligatures (RTL A, B) | After M, try a common-ligature preference on Arabic/Persian text with joiners/nonjoiners, compare glyph joining and punctuation screenshots. Proceed only if obligatory shaping and range hits survive all examples. Default preserves current shaping. |
| CJK-specific controls (CJK A, CSS12) | After N/O, trial Japanese letter spacing alone, compare glyph gaps and prohibited punctuation breaks; defer Chinese/Korean spacing independently until similar fixtures pass. Default preserves normal spacing. |
| Horizontal document-level RTL (RTL D/B/A) | Hand off prerequisites to #219. Only after its geometry investigation, an isolated direction switch on an explicitly marked CC0 document can test forward/back progression, first/last spread, fragment and Locator restoration at both widths. Require all text reachable once in forward order, correct reading mark and no negative/incorrect progression, with the full gate. Defer if any geometry assumption fails. No direction implementation is proposed here. |

## Owner sequencing

Review A–C as the first independently releasable settings increments. Review D–O as separate experiments with the specified dependencies; a successful experiment informs a later implementation issue. Language metadata is a prerequisite for document-wide language features. The #219 pagination investigation found horizontal RTL requires direction-aware position geometry. Vertical writing is outside scope. Review that outcome before drafting a horizontal RTL implementation. No deploy, runtime tests or browser experiments were performed for this documentation assessment.
