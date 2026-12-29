#!/bin/sh
# Start the stdio MCP server with the repository .env loaded.
#
# The MCP server runs on the request path, and AD-6 makes config validation
# refuse to start when WORKER_DATABASE_URL is present. Loading .env.example
# therefore needs one deliberate unset before the process starts; request-path
# code itself never reads process.env directly (see packages/shared/src/config.ts).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
ENV_FILE="$REPO_ROOT/.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

unset WORKER_DATABASE_URL

exec node "$SCRIPT_DIR/src/main.ts" "$@"
