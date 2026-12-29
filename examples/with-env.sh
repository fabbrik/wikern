#!/bin/sh
# Run an example with the repository .env loaded and WORKER_DATABASE_URL removed.
#
# The examples drive the stdio MCP server, which runs on the request path. AD-6
# makes config validation refuse to start when the worker credential is present,
# so loading .env.example needs one deliberate removal before anything starts.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ENV_FILE="$SCRIPT_DIR/../.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi

unset WORKER_DATABASE_URL

exec "$@"
