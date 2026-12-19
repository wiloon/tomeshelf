#!/usr/bin/env bash
# One lock per worktree, shared by task and package entry points.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd -P)
if [ "${TOMESHELF_BROWSER_LOCK:-}" = "$root" ]; then
  exec "$@"
fi
runner=$(mktemp -d)
trap 'rm -rf "$runner"' EXIT
go build -o "$runner/browserlock" "$root/scripts/browserlock/main.go"
exec "$runner/browserlock" "$root" "$@"
