#!/usr/bin/env bash
set -euo pipefail
task build
cd web
exec pnpm run e2e "$@"
