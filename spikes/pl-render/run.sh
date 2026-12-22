#!/bin/sh
# Usage: PL_DIR=... COURSE_DIR=... ./run.sh check.ts|server.ts
set -eu
here=$(cd "$(dirname "$0")" && pwd)
exec "$PL_DIR/apps/prairielearn/node_modules/.bin/tsx" \
  --tsconfig "$PL_DIR/apps/prairielearn/src/tsconfig.json" "$here/$1"
