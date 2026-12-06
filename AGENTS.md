# AI Agents

Tomeshelf is an EPUB reader. It renders book text into the main document, with no iframe and no shadow DOM, so word-lookup extensions such as ENX work on it (ADR-0001). Every change keeps the book text there. The DOM contract (ADR-0006) is a public API: changing it is a breaking change.

It runs as a private instance, which stores books on its server, or a public instance, whose server never receives a book's content: no bytes, title, file name or text (ADR-0011). Every change keeps a public instance's book content in the user's browser.

## Taking an issue

1. Pick a `ready-for-agent` issue with no open blockers (`docs/agents/issue-tracker.md`, **Count open blockers**). Read its body and comments, and the ADRs it cites.
2. Work in a git worktree branched from `origin/main`, on a `feat/…`, `fix/…` or `docs/…` branch. Other agent sessions may be working in the main checkout at the same time.
3. Build it test-first with the matching skill (table below).
4. Open a PR with the `pr` skill. Its body says `Closes #<n>` and names every check you did not run. When its `## Manual checks` is not `none`, shoot each item as `docs/agents/screenshots.md` describes.

The work is done when every acceptance criterion in the issue is checked off and `task ci:changed` passes on your committed changes. `task ci:changed` runs only the checks the diff against `origin/main` needs (`BASE=<ref>` changes the base, `DRY_RUN=1` prints the selection). `task ci` runs every CI check locally; `task e2e` runs the Playwright tests against the built binary. GitHub Actions runs both.

## Tests

General testing rules: `docs/agents/testing-conventions.md`. Tomeshelf specifics:

- Vitest runs under jsdom (small tests). `go test` is small, or medium where it starts a server or a subprocess. Playwright runs the built binary in a real browser (large).
- Layout, overflow, scrolling, phone and desktop widths, and anything an extension sees in a real page need Playwright, not jsdom.
- Test books are public domain or CC0 only (hand-made fixtures, Standard Ebooks). Large books stay out of the repo.
- E2E tests create their own admin through first-run setup on a fresh data directory, so they need no secrets.

## Conventions

- **English** for code, comments, docs, ADRs, issues and UI copy.
- **Commits** are conventional (`feat: …`, `fix: …`, `docs(adr): …`) and signed off with `git commit -s`; the DCO check rejects unsigned commits.
- **Book HTML is untrusted** (ADR-0004): it reaches the DOM only through the DOMPurify Trusted Types policy.
- **Vocabulary** comes from `GLOSSARY.md`. Use *document*, not *chapter*, for one file in the reading order.
- **Naming.** Write `Tomeshelf` where the name is shown as a word (UI text, Markdown prose) and `tomeshelf` where a program, shell or extension matches it (identifiers, the DOM contract, code spans). Code comments and log messages stay as they are.
- **Decisions.** When work contradicts an ADR, say so in the issue and stop for the owner. A new decision that is hard to reverse goes through `domain-modeling` as an ADR.
- **Keep ADRs short.** A few sentences: the context, the decision and why. Name a rejected option only where a reader would ask "why not X?". Implementation detail (module split, interfaces, steps, acceptance) goes in the issue, which stays editable; the ADR keeps only the decision. An accepted ADR may get wording, fact and link fixes, but its decision stays. A changed decision is a new ADR that names the ADR it supersedes and why; the old ADR stays in place with its status set to `Superseded by ADR-NNNN`.
- **ADRs and issues link both ways.** An ADR states its own context: it may cite the issue or PR that prompted it by number, as a reference, never as a stand-in for the context ("see #N for background"). A new decision gets a short decision issue first: label `decision`, never `ready-for-agent`. Its ADR PR closes it with `Closes #N`. Every issue that implements the decision is marked *blocked by* the decision issue with GitHub's native issue dependencies (a PR cannot be a blocker), so it may get `ready-for-agent` before the ADR merges: baton skips an issue with an open blocker and starts it once the merge closes the decision issue (baton ADR 0038). An ADR PR closed without merging leaves the decision issue open, so its work keeps waiting. Once the ADR merges, comment on the prompting issue with its path (`Decision recorded in docs/adr/NNNN-….md`); an issue opened to implement the ADR links back to it.

## Skills

| Work | Skill |
| --- | --- |
| A feature or bug fix | `tdd` |
| Something broken, throwing or slow, cause unknown | `diagnosing-bugs` |
| A glossary term or an ADR | `domain-modeling` |
| A module's interface, or where a seam goes | `codebase-design` |
| Answering a design question with throwaway code | `prototype` |
| Reviewing a branch or PR | `code-review` |
| Writing a PR body | `pr` |
| Editing this file or any doc agents read | `writing-for-agents` |

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for `wiloon/tomeshelf`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md` and ADRs in `docs/adr/`. See `docs/agents/domain.md`.
