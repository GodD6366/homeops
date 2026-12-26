#!/usr/bin/env bash
# Thin wrapper: every call delegates to the homeops CLI, which is a pure HTTP client
# for the HOMEOPS API. The module is chosen by the caller, not by this script.
set -euo pipefail
BIN="${HOMEOPS_BIN:-${HOME:-}/.local/bin/homeops}"
if [[ ! -x "$BIN" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  REPO_BIN="$SCRIPT_DIR/../../../bin/homeops.mjs"
  [[ -x "$REPO_BIN" ]] && BIN="$REPO_BIN"
fi
if [[ ! -x "$BIN" ]]; then
  echo "homeops CLI not found; run 'npm run skills:install' in homeops first" >&2
  exit 1
fi
exec "$BIN" "$@"
