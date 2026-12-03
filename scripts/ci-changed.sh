#!/usr/bin/env bash
# Run only the CI checks the committed changes in BASE...HEAD need.
#
#   BASE=<ref>  base to diff against (default origin/main)
#   DRY_RUN=1   print the selection and run nothing
#
# Kept compatible with macOS Bash 3.2 and BSD tools: no associative arrays,
# no mapfile, no GNU-only options.
set -euo pipefail

base="${BASE:-origin/main}"

if ! git rev-parse --verify --quiet "$base^{commit}" >/dev/null; then
  echo "ci-changed: invalid base ref: $base" >&2
  exit 1
fi

# Name-status lines: "<status><TAB><path>", one per changed path.
changes=$(git diff --name-status --no-renames "$base...HEAD") || {
  echo "ci-changed: git diff failed for $base...HEAD" >&2
  exit 1
}

full=0 actionlint=0 lint=0 typecheck=0 webtest=0 gotest=0 allspecs=0
specs=""

add_spec() {
  specs="$specs
e2e/$1.spec.ts"
}

web_checks() {
  lint=1
  typecheck=1
  webtest=1
}

# Maps one non-test UI file under web/src/ to the specs it affects.
select_ui_specs() {
  local path="$1" dir name
  dir=$(dirname "$path")
  name=$(basename "$path")
  if [ "$dir" != "web/src" ]; then
    allspecs=1
    return
  fi
  case "$name" in
    reader.tsx) add_spec reader; add_spec contract ;;
    pages*.ts) add_spec pages; add_spec contract ;;
    spread-*.ts) add_spec pages ;;
    page-numbers.ts) add_spec page-numbers ;;
    position.ts) add_spec position; add_spec reading-mark; add_spec contract ;;
    position*.ts | position*.tsx | use-reading-position.ts | save-queue.ts)
      add_spec position; add_spec reading-mark ;;
    navigator.ts) add_spec contract ;;
    library.tsx)
      add_spec library; add_spec covers; add_spec card-menu
      add_spec delete; add_spec import ;;
    settings.tsx) add_spec settings; add_spec fonts ;;
    auth.tsx) add_spec account; add_spec first-run ;;
    shell.tsx) add_spec shell ;;
    *) allspecs=1 ;;
  esac
}

classify() {
  local status="$1" path="$2" name
  name=$(basename "$path")
  case "$path" in
    *.go)
      gotest=1
      return ;;
    Taskfile.yml | go.mod | go.sum | web/package.json | web/pnpm-lock.yaml \
      | web/tsconfig.json | web/biome.json | web/playwright.config.ts \
      | .github/scripts/*)
      full=1
      return ;;
    .github/*)
      actionlint=1
      return ;;
    *.md | docs/* | LICENSE | renovate.json | deploy/*)
      return ;;
  esac
  case "$path" in
    cmd/* | internal/* | scripts/* | testdata/* | sqlc.yaml | web/public/fonts/*)
      gotest=1 ;;
  esac
  case "$path" in
    web/e2e/*)
      lint=1
      typecheck=1
      case "$path" in
        web/e2e/*.spec.ts)
          if [ "$status" = "D" ]; then
            allspecs=1
          else
            add_spec "$(basename "$name" .spec.ts)"
          fi ;;
        *) allspecs=1 ;;
      esac ;;
    web/*)
      web_checks
      case "$path" in
        web/src/*.test.ts | web/src/*.test.tsx | web/src/test-setup.ts) ;;
        web/src/* | web/index.html | web/public/* | web/vite.config.ts)
          select_ui_specs "$path" ;;
      esac ;;
    cmd/* | internal/* | scripts/* | testdata/* | sqlc.yaml) ;;
    *) full=1 ;;
  esac
}

while IFS="$(printf '\t')" read -r status path; do
  [ -n "$path" ] || continue
  classify "$status" "$path"
done <<EOF
$changes
EOF

if [ "$full" = 1 ]; then
  echo "check: ci"
else
  [ "$actionlint" = 1 ] && echo "check: actionlint"
  [ "$lint" = 1 ] && echo "check: lint"
  [ "$typecheck" = 1 ] && echo "check: typecheck"
  [ "$webtest" = 1 ] && echo "check: test:web"
  if [ "$gotest" = 1 ]; then
    # The Go package embeds web/dist, so vet and tests need the build.
    echo "check: build:web"
    echo "check: test:go"
  fi
fi

spec_args=""
if [ "$allspecs" = 1 ]; then
  echo "spec: all"
else
  spec_args=$(printf '%s\n' "$specs" | sed '/^$/d' | sort -u)
  if [ -n "$spec_args" ]; then
    printf '%s\n' "$spec_args" | sed 's/^/spec: /'
  fi
fi

if [ "$full" = 0 ] && [ "$actionlint$lint$typecheck$webtest$gotest$allspecs" = "000000" ] && [ -z "$spec_args" ]; then
  echo "no checks needed"
fi

if [ -n "${DRY_RUN:-}" ]; then
  exit 0
fi

if [ "$full" = 1 ]; then
  task ci
else
  [ "$actionlint" = 1 ] && task actionlint
  [ "$lint" = 1 ] && task lint
  [ "$typecheck" = 1 ] && task typecheck
  [ "$webtest" = 1 ] && task test:web
  if [ "$gotest" = 1 ]; then
    task build:web
    task test:go
  fi
fi

if [ "$allspecs" = 1 ]; then
  task e2e
elif [ -n "$spec_args" ]; then
  # shellcheck disable=SC2086
  task e2e -- $spec_args
fi
