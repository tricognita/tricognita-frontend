#!/usr/bin/env bash
# api-ctl.sh stop|start : stop or restart ONLY the disposable stack's own Go API (used by the outage spec).
set -euo pipefail
S=${E2E_STACK_DIR:-/tmp/claude-1000/e2e-stack}
# shellcheck disable=SC1091
. "$S/stack.vars"
APIP=${E2E_API_PORT:-${E2E_API_URL##*:}}   # the port of THIS stack (stack.vars), never another stack's default
case "${1:-}" in
  stop)  pkill -f "$S/tri-api" || true; sleep 1; echo stopped ;;
  start)
    nohup env RLS_ENFORCE=true REDIS_FAIL_OPEN=true DATABASE_URL="$E2E_DB_APP_URL" ADMIN_API_KEY="$ADMIN_API_KEY" \
      INTERNAL_SERVICE_KEY="$INTERNAL_SERVICE_KEY" SENTINEL_JIT_SECRET="$SENTINEL_JIT_SECRET" \
      IDENTITY_MFA_KEYS="$IDENTITY_MFA_KEYS" CREDENTIAL_MASTER_KEY="$CREDENTIAL_MASTER_KEY" MIGRATE_ON_BOOT=false PORT="$APIP" \
      IP_RATE_LIMIT_RPS=1000 IP_RATE_LIMIT_BURST=5000 "$S/tri-api" >>"$S/api.log" 2>&1 &
    for i in $(seq 40); do curl -sf -m 2 "$E2E_API_URL/healthz" >/dev/null && { echo started; exit 0; }; sleep 1; done
    echo "api did not start" >&2; exit 1 ;;
  *) echo "usage: api-ctl.sh stop|start" >&2; exit 2 ;;
esac
