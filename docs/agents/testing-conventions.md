<!-- Copied from wiloon/hub docs/conventions/testing.md @ 341c191. Edit the source in wiloon/hub first, never this copy. -->

# Testing

Owner-level testing convention for every repo the owner runs. Repos carry a copy of this file (see "Distribution" below) and add only what is specific to them: commands, test types, fixtures, sign-in for e2e.

## Process skills

The repos follow the `mattpocock-skills` plugin for process: `tdd` for building test-first, `diagnosing-bugs` for hard bugs, `codebase-design` for seams that make code testable. Run the matching skill instead of improvising the process. This file sets the rules those skills operate within. Where they disagree, this file wins. Example: where the full suite runs (below) is our own decision, made after measuring the cost.

## Writing tests

- **Red, green, refactor, in small steps.** Write one failing test for the next behaviour, watch it go red, write the least code that turns it green, then refactor.
- **Prove the red.** A test that passes on the old code proves nothing. A bug fix starts with a regression test that reproduces the bug and fails before the fix.
- **Test behaviour, not implementation.** One test per behaviour, asserting on outputs and visible effects, so a refactor that keeps behaviour keeps the tests green.
- **Characterize before refactoring.** Measure coverage first; pin uncovered behaviour with characterization tests before changing it.
- **Size tests by what they touch, not by name.** Small: one process, no network, no real disk beyond a temp dir, milliseconds. Medium: one machine (a real database, a subprocess, a local server). Large: real browsers, real external services, multiple machines. Most tests are small, plenty are medium, a few are large (the testing pyramid/trophy). Each repo says which of its test types maps to which size.
- **jsdom and similar fakes lock logic only.** Layout, positioning, overflow, scrolling, colour and animation need a real browser (Playwright).
- **Contract tests at service boundaries** (e.g. a UI and its API) instead of large end-to-end tests for every combination.

## Hermetic tests

- A test builds its own world and leaves nothing behind. No fixed paths like `/tmp/<name>`: use the per-test temp dir (`tmp_path` in pytest, `t.TempDir()` in Go, the framework's equivalent elsewhere).
- No shared mutable state between tests, no ordering assumptions, no dependence on the developer's environment (env vars, `~/.config`, installed tools beyond what the repo declares).
- Tests pass on Linux (CI, SER8) and macOS (the owner's laptop). Prefer fixing portability over classifying tests. Skip only genuinely platform-bound tests (systemd, GNU-only tools), with the reason in the skip.
- Hermetic tests can run in parallel. Once a suite is, CI runs it in parallel (`pytest -n auto`, `go test` defaults, Vitest/Playwright workers).

## Flaky tests

A test that fails without a code change is a bug. Don't retry until it passes. Open an issue (P1 if it blocks merges), quarantine the test with a skip that names the issue, and fix the cause.

## Where tests run

| Where | What |
| --- | --- |
| Local (Mac) and SER8 agent runs | Only the checks the change touches (e.g. ENX's `task ci:changed`, the test file for the touched module narrowed with `-k`). This includes the regression test a bug fix adds. |
| GitHub CI | The full suite, on every PR (merge gate) and on `main`. |
| SER8 nightly | The full suite plus the slow lanes CI doesn't run (Playwright, e2e), on `origin/main`. |

- When CI fails, reproduce only the failing tests locally, fix, push, and let CI confirm.
- Run the full suite locally only when there's a reason: CI is down, or the change is cross-cutting (test infrastructure, shared fixtures, dependency upgrades).
- Each repo provides one "changed" command that runs the checks for the files changed since a base ref, and baton's `ci_command` for that repo points at it.

Background: on 2026-11-25 baton's full suite took ~7.5 min in CI and ~19 min serially on the Mac, and SER8 ran it before every agent push (wiloon/baton#284, #285).

## What goes in a GitHub issue

General rules live here and in the repo's copy, never repeated per issue. An issue states only its own test requirements under **Acceptance criteria**, for example:

- a bug: "a regression test reproduces it and fails before the fix"
- a platform or layout concern: "passes on macOS", "Playwright asserts the button's position"

## Distribution

Agents read only their own repo, and baton also runs Codex and Cursor on SER8, so this file reaches them as a copy in each repo, not by loading hub into their sessions:

- Each repo keeps `docs/agents/testing-conventions.md`, a verbatim copy of this file under a header naming the source and the hub commit it was copied from.
- The repo's AGENTS.md links to it in one line, then keeps only repo-specific testing details.
- Change the rule here first, then update the copies via an issue per repo. Never edit a copy directly.
