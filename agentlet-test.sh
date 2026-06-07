#!/usr/bin/env bash
set -euo pipefail

# Run agentlet from sources, with the pi backend also resolved from this repo's sources.
# Usage: ./agentlet-test.sh run <role> [--task <file>] ["task text"] [--model <id>] [--provider <name>] ...
# Provider/model are passed straight through; set the matching API key env var yourself.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# pi reads API keys from the environment and does not load dotenv itself, so load
# .env.local here (KEY=VALUE lines) before spawning. Existing env vars take precedence.
ENV_FILE="$SCRIPT_DIR/.env.local"
if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}" # ltrim
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" != *=* ]] && continue
    name="${line%%=*}"
    name="$(printf '%s' "$name" | tr -d '[:space:]')"
    value="${line#*=}"
    value="${value%\"}"; value="${value#\"}"
    value="${value%\'}"; value="${value#\'}"
    if [[ -n "$name" && -z "${!name:-}" ]]; then export "$name=$value"; fi
  done < "$ENV_FILE"
fi

TSX_BIN="$SCRIPT_DIR/node_modules/.bin/tsx"
if [[ ! -x "$TSX_BIN" ]]; then
  echo "tsx not found at $TSX_BIN. Run 'npm install --ignore-scripts' from the repo root first." >&2
  exit 1
fi

PI_CLI="$SCRIPT_DIR/packages/coding-agent/src/cli.ts"
AGENTLET_CLI="$SCRIPT_DIR/packages/agentlet/src/cli.ts"

# Paths placed in env vars are consumed by a native node process, so under git-bash on
# Windows convert MSYS paths (/f/...) to forward-slash Windows paths (F:/...) that node and
# JSON both accept. On Linux/macOS this is a no-op.
to_native() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}
PI_CLI_NATIVE="$(to_native "$PI_CLI")"

# tsx is passed as an absolute file URL (not the bare "tsx" specifier) because the worker's
# cwd may be another repo with no node_modules/tsx; bare specifiers resolve from the child cwd.
TSX_LOADER_NATIVE="$(to_native "$SCRIPT_DIR/node_modules/tsx/dist/loader.mjs")"
case "$TSX_LOADER_NATIVE" in
  /*) TSX_URL="file://$TSX_LOADER_NATIVE" ;;
  *)  TSX_URL="file:///$TSX_LOADER_NATIVE" ;;
esac

# Make agentlet spawn pi via `node --import <tsx> <pi cli>`, using the root tsconfig so the
# workspace path aliases (@earendil-works/*) resolve to TypeScript sources (no build needed).
export AGENTLET_PI_BIN=node
export TSX_TSCONFIG_PATH="$(to_native "$SCRIPT_DIR/tsconfig.json")"
export AGENTLET_PI_PREFIX_ARGS="[\"--import\",\"$TSX_URL\",\"$PI_CLI_NATIVE\"]"

"$TSX_BIN" "$AGENTLET_CLI" "$@"
