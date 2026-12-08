#!/usr/bin/env bash
# Stops only the E2E stack's own processes (matched by its own port/path).
S=${E2E_STACK_DIR:-/tmp/claude-1000/e2e-stack}; WEBP=${E2E_WEB_PORT:-13481}
pkill -f "next dev -p $WEBP" 2>/dev/null; pkill -f "$S/tri-api" 2>/dev/null
[ -d "$S/pgdata" ] && "${PG_BIN:-/usr/lib/postgresql/16/bin}/pg_ctl" -D "$S/pgdata" -m fast stop >/dev/null 2>&1
echo stopped
