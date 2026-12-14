# AI Agents

The rules shared by every repository baton runs (ADRs, issues, expand/migrate/contract, worktrees, commits and PRs, secrets, comments, owner sessions, domain-driven design) are generated at the end of this file from [wiloon/baton `docs/rules/`](https://github.com/wiloon/baton/tree/main/docs/rules). Edit them there, never in a block.

Tomeshelf is an EPUB reader. It renders book text into the main document, with no iframe and no shadow DOM, so word-lookup extensions such as ENX work on it (ADR-0001). Every change keeps the book text there. The DOM contract (ADR-0006) is a public API: changing it is a breaking change.

It runs as a private instance, which stores books on its server, or a public instance, whose server never receives a book's content: no bytes, title, file name or text (ADR-0011). Every change keeps a public instance's book content in the user's browser.

## Taking an issue

1. Pick a `ready-for-agent` issue with no open blockers (`docs/agents/issue-tracker.md`, **Count open blockers**). Read its body and comments, and the ADRs it cites.
2. Work in a git worktree (the generated `worktree` rule below).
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
- **Commits** follow the generated `commits-prs` rule and are also signed off with `git commit -s`; the DCO check rejects unsigned commits.
- **Book HTML is untrusted** (ADR-0004): it reaches the DOM only through the DOMPurify Trusted Types policy.
- **Vocabulary** comes from `GLOSSARY.md`. Use *document*, not *chapter*, for one file in the reading order.
- **Naming.** Write `Tomeshelf` where the name is shown as a word (UI text, Markdown prose) and `tomeshelf` where a program, shell or extension matches it (identifiers, the DOM contract, code spans). Code comments and log messages stay as they are.
- **Decisions.** When work contradicts an ADR, say so in the issue and stop for the owner. A new decision that is hard to reverse goes through `domain-modeling` as an ADR.
- **ADRs and issues** follow the generated `adr` and `issues` rules below.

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

<!-- BEGIN generated from wiloon/baton docs/rules/adr.md; edit the source -->
## Architecture decision records (ADRs)

An ADR records one decision in `docs/adr/` (or the directory the repository's own docs name).

- **When to write one.** Only when all three hold: the decision is hard to reverse, it would surprise a reader without the context, and it was a real trade-off. Everything else goes in the issue.
- **Keep it short.** A few sentences each for the context, the decision, why, and the consequences (what becomes easier or harder). Name a rejected option only where a reader would ask "why not X?". Implementation detail (module split, interfaces, steps, acceptance) goes in the issue, which stays editable.
- **One decision per ADR**, so it can later be replaced as a whole.
- **Numbering.** A new ADR takes the next number unused on every branch and worktree, not just on `main` (`git fetch && git log --all --name-only --format= -- <adr dir> | sort -u`).
- **A shared concept has one owner ADR.** A concept several features rely on (who may use AI, a credit balance, a tier, a quota, a device identifier) is defined in its concept ADR and only there. A feature ADR names the concept by its glossary term and says only what the feature does with it. The glossary entry gives a one-line definition and links the owner ADR. Before writing an ADR, look up the concepts it needs in the glossary and cite the ones that already have an owner.
- **Concept and mechanism apart.** A mechanism that feeds a concept (a daily allowance feeding AI access) gets its own ADR, so tuning the mechanism leaves the concept's ADR untouched.
- **Accepted ADRs keep their decision.** Wording, fact and link fixes are fine. The body states only the decision as it stands: what changed and why goes in the commit message and PR description, never in a revision-record section.
- **Supersede whole, don't amend in parts.** When a decision changes, write a new ADR that restates every rule still in force and names the ADR it supersedes and why; the old ADR stays in place with status `superseded by ADR-NNNN`. Don't leave the current rule spread across several ADRs. If only one of an old ADR's decisions changes, the old ADR held more than one decision; the new ADR restates the part that still stands. One exception: when a new concept ADR takes over a concept that older ADRs each restated, those older ADRs get `amended by ADR-NNNN` for that concept and keep the rest.
- **Status line.** Lowercase, the repository's own number padding (`ADR-146`, `ADR-0055`), nothing else on the line: `status: proposed`, `status: accepted`, `status: rejected` (considered and not adopted; kept so it isn't proposed again), `status: deprecated` (no longer applies and nothing replaces it), `status: superseded by ADR-NNNN`, `status: accepted (amended by ADR-NNNN)` (several: `amended by ADR-NNNN, ADR-MMMM`). No dates or explanations in the status; those belong in the newer ADR. A prose status is normalized when the ADR is next touched.
- **ADRs and issues link both ways.** An ADR states its own context: it may cite the issue or PR that prompted it by number, never as a stand-in for the context ("see #N for background"). An issue that implements an ADR links it, and once the ADR merges the prompting issue gets a comment with its path.
- **Experiment before a lasting decision.** When a design's benefit is still a guess (a new pipeline stage, a scheduling policy, a workflow change), first propose the smallest experiment that would show whether it works: behind a switch whose default keeps today's behaviour, limited to one repository or a share of the work where possible, with the measure and the review date written down. Until the data is in, the issue says it is an experiment, and the ADR is written once the data decides. Skip this for choices that are cheap to reverse or already backed by evidence.
<!-- END generated from wiloon/baton docs/rules/adr.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/issues.md; edit the source -->
## Drafting issues for a repository baton runs

The repository owner authorizes work; agents and other people draft and triage it.

- **Body structure.** `## Problem` (or `## Change` for planned work), `## Acceptance` (a checklist), `## Touches` (the modules or paths it changes), and `## Before release` only when the owner must act outside the repository before a release. A bug adds reproduction steps and the expected and observed behaviour.
- **Author marker.** An issue body drafted or rewritten outside baton's spec loop ends with one line naming the drafting vendor and model, replacing any existing marker: `<!-- baton-author: vendor=<vendor> model=<exact model id> -->`. It steers the first spec review to another vendor and grants nothing.
- **Small enough to dispatch.** Every issue that will be dispatched does one thing: at most 3 modules in `## Touches`, roughly 400 changed lines or less, one sub-project, and about 4 acceptance criteria. Above that, split it while drafting, with the owner, before it gets `ready-for-agent`: large work becomes GitHub sub-issues of a parent, linked by *blocked by*. Don't add size labels; if baton rates a sub-issue `L`, the split was too coarse.
- **Checkable acceptance.** Each criterion must be checkable by the agent in its own environment (the repository's docs say what that has). A check that needs another environment is either a manual check in the owner's pre-release list or its own issue that makes the case expressible in code.
- **Parent and sub-issues.** The owner labels only the parent `ready-for-agent`. Sub-issues the owner created inherit it at every depth and get no label of their own; the pipeline never creates sub-issues. A hold label (`ready-for-human`, `needs-info`, `needs-verify`, `decision`) or an open blocker on a parent pauses everything below it. A parent waits while any sub-issue is open; then an authorized parent gets a read-only closing check that closes it or hands it to the owner. A roadmap that is never dispatched gets `tracking`, never `ready-for-agent`.
- **Decision issues.** A new decision (hard to reverse, surprising without context, a real trade-off) first gets a short decision issue: label `decision`, never `ready-for-agent`. Its ADR PR says `Closes #N`. Every issue that implements the decision is marked *blocked by* the decision issue with GitHub's issue dependencies (a PR can't be a blocker), so it may get `ready-for-agent` at once; baton starts it after the ADR merge closes the decision issue.
- **Only the owner authorizes.** `ready-for-agent` counts only when the owner's login applied it.
- **Language.** Issues, PRs and commits are written in English. ADRs use the language the repository's own docs set, English by default.
<!-- END generated from wiloon/baton docs/rules/issues.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/expand-contract.md; edit the source -->
## Interface changes: expand, migrate, contract

`main` stays releasable after every merge: a release tagged between any two merges must work, and so must rolling back to the previous release. A change to an interface between parts that deploy separately (an API and its clients, a database schema and the code, a config key and the code that reads it, a website and the store extension or app that lags it) goes in steps:

1. **Expand:** the provider accepts both the old and the new form (a new optional field, a new endpoint, a nullable column, a defaulted config key). The previous release still works against it.
2. **Migrate:** callers move to the new form, each in its own PR.
3. **Contract:** remove the old form only once every deployed consumer has moved. A store extension or app counts as deployed until its release is live and older versions have aged out.

- Never plan two PRs that must ship together or merge in a set order to keep production working.
- If a change can't be split this way, put the new behaviour behind a switch whose default keeps today's behaviour, and flip it once both sides are live. Open the issue that removes the switch when you add it, so switches don't pile up.
- When drafting, write the steps as separate issues linked by *blocked by*, and say in each which form it keeps accepting.
<!-- END generated from wiloon/baton docs/rules/expand-contract.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/worktree.md; edit the source -->
## Work in a git worktree

Other agents and people may be using a repository's main checkout at the same time.

- **Read-only work** (questions, reading code, reviews) stays in the main checkout.
- **Already in a worktree?** If you were started inside one (baton starts every agent in one), work there and don't create another.
- **New work:** before the first file change, fetch and create a worktree on a new branch from `origin/main`: `git fetch origin && git worktree add -b <type>/<topic> ../<repo>-wt-<topic> origin/main`, with `<type>` one of `feat`, `fix`, `docs`, `chore`, `refactor`, `test`.
- **Continuing a branch:** work where it is already checked out, or `git worktree add ../<repo>-wt-<topic> <branch>`.
- **Others' changes:** never edit, stash, reset or commit uncommitted changes in the main checkout that you didn't make.
- **Setup:** a new worktree has no untracked files. Copy the local files the work needs (env files) from the main checkout and run the repository's setup inside the worktree; the repository's own docs list both.
- **After the PR merges:** pull requests are squash-merged, so the branch's commits never become ancestors of `main` and `git branch --merged` won't list it. Confirm with `gh pr view <n> --json state` that it is `MERGED`, then `git worktree remove <path>`, `git branch -D <branch>`, and in the main checkout `git switch main && git pull --ff-only`. Do this yourself rather than telling the user that local `main` is behind.
<!-- END generated from wiloon/baton docs/rules/worktree.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/commits-prs.md; edit the source -->
## Commits and pull requests

- **Conventional Commits.** A commit subject and a PR title read `<type>(<scope>): <summary>`: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`; the scope is optional. Write the summary in the imperative or as a plain statement of the new behaviour, lowercase, no trailing period.
- **Squash merge only.** Each PR lands as one commit whose subject is the PR title, so the title must stand alone in `git log`.
- **One concern per PR.** It does what its issue asks and nothing unrelated; a refactor the change needs may come along, a drive-by cleanup gets its own PR.
- **PR body.** Say what changed and why, how it was checked, and every check you did not run. `Closes #N` links the issue it finishes.
- **Agent co-authorship.** A commit written with an agent keeps a `Co-Authored-By:` trailer naming it.
- **Never** force-push `main`, push to `main` directly, or merge a PR you weren't asked to merge.
<!-- END generated from wiloon/baton docs/rules/commits-prs.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/secrets.md; edit the source -->
## Secrets

- **Never commit a secret**: tokens, passwords, private keys, credentials files, `.env` files with real values. Real values live in the repository's secret store (its docs name it), and configuration refers to them by name.
- **Never print one.** To check which secret you hold, show only its length or prefix, or call an endpoint that identifies its owner.
- **Scan before you commit.** Run the repository's secret scan (gitleaks) before committing; CI runs the same check.
- **The allowlist is for non-secrets only**: public values and test fixtures that were never secret. A value that still works moves to the secret store; it is never allowlisted.
- **A leaked secret is rotated**, not just deleted: removing it from the tip leaves it in history.
<!-- END generated from wiloon/baton docs/rules/secrets.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/config-comments.md; edit the source -->
## Comments in configuration and code

A comment says why the thing is the way it is now: the reason for a value, a constraint, what to know before changing it.

- **No change history** ("changed from A to B on <date>", "used to be…"). History belongs in commit messages and PR descriptions, decisions in ADRs, work in issues; a comment may cite their numbers.
- **When you change a value, rewrite the comment beside it** so it gives the new value's reason; don't append a history line below.
- **A history comment you touch** is folded into one "why" sentence; there is no separate cleanup PR.
<!-- END generated from wiloon/baton docs/rules/config-comments.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/owner-session.md; edit the source -->
## Acting on GitHub with the owner's login

An interactive session may act on GitHub with the owner's login, so GitHub can't tell what the owner typed from what a session did on the owner's instruction. Make every session action visible as such.

- **Footer on text a session writes** (comments, issue and PR bodies, review replies):
  ```
  <sub>Posted by <tool> (<exact model id>) on behalf of @<owner>, in an owner-approved interactive session.</sub>
  <!-- owner-session: vendor=<vendor> model=<exact model id> -->
  ```
  An issue body keeps its `baton-author` marker after it.
- **Actions without text** (labels, priority, close, reopen, merge, sub-issue and dependency links): post one comment per changed item listing what was done, with the footer. A close or merge gets its own comment.
- **Exception, until wiloon/baton#1052 confirms baton still reads them as the owner's:** "Owner answer" replies to spec questions, fix instructions posted before `agent-fix`, and `/baton` commands carry no footer; list those actions in a separate footer comment instead.
- The footer is attribution only. Authority is still the owner's login and the owner's approval in the session.
<!-- END generated from wiloon/baton docs/rules/owner-session.md -->

<!-- BEGIN generated from wiloon/baton docs/rules/domain.md; edit the source -->
## Domain-driven design

Every repository names things in one shared language. The rules after the first apply to application code; configuration and infrastructure repositories follow only the first.

- **Ubiquitous language.** Name types, functions, tests, UI states, issues and config keys with the terms in the repository's `GLOSSARY.md` and its ADRs. Don't drift to a synonym the glossary avoids. A missing or fuzzy term is settled in the glossary (the `domain-modeling` skill) before it spreads into code.
- **Bounded contexts.** A repository is one context with one root `GLOSSARY.md` until two parts use the same word for different things; then each context gets its own glossary, and a context map says how they relate.
- **A domain core free of frameworks and I/O.** Business rules live in plain modules that import no HTTP, SQL, UI framework, browser or platform API, file system, clock or network client.
- **I/O enters through the constructor or the parameter list.** Repositories, API clients, storage, clocks and platform wrappers are passed in as interfaces, so the core runs in unit tests on fakes with no database or network.
- **Edges stay thin.** HTTP handlers, CLI entry points, UI components, workers and scripts translate input into domain calls and results into output. A rule found in an edge is moved into the core.
- **Legacy code shrinks as you touch it.** When a change lands in a file that mixes rules with wiring, pin the behaviour you touch with tests, then move that rule into the core; leave the rest for its own change.
- **Plain stays plain.** A CRUD endpoint, a static view or a thin script gets no service layer for its own sake. Tactical patterns (aggregates, entities, value objects, domain events) are used where the domain is complex enough to need them, not by default.
<!-- END generated from wiloon/baton docs/rules/domain.md -->
