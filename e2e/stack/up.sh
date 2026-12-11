#!/usr/bin/env bash
# Disposable LOCAL stack for the E2E acceptance suite. Nothing here touches the
# shared dev stack (13000/18080/55437) or any hosted service.
#   postgres 16 (own initdb cluster, port $E2E_PG_PORT) -> provision schema+migrations 001..039
#   + NOBYPASSRLS runtime role -> Go API (binary, $E2E_API_PORT) -> Next dev ($E2E_WEB_PORT)
# All secrets are generated per run into $E2E_STACK_DIR/stack.vars (outside git, never printed).
# Usage: E2E_GO_REPO=<go worktree> e2e/stack/up.sh        (down.sh stops everything)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); FE=$(cd "$HERE/../.." && pwd)
: "${E2E_GO_REPO:?set E2E_GO_REPO to the Go worktree root (contains api/ and scripts/ci/provision-db.sh)}"
S=${E2E_STACK_DIR:-/tmp/claude-1000/e2e-stack}; mkdir -p "$S"
PGP=${E2E_PG_PORT:-55481}; APIP=${E2E_API_PORT:-18481}; WEBP=${E2E_WEB_PORT:-13481}
PGB=${PG_BIN:-/usr/lib/postgresql/16/bin}; SOCK=/tmp/claude-1000/e2esock; mkdir -p "$SOCK"
if [ ! -f "$S/stack.vars" ]; then
  for p in $PGP $APIP $WEBP; do
    if ss -ltn | grep -q ":$p "; then echo "port $p busy" >&2; exit 1; fi
  done
fi
rnd() { openssl rand -hex "${1:-24}"; }
if [ ! -f "$S/stack.vars" ]; then
  [ -d "$S/pgdata" ] && mv "$S/pgdata" "$S/pgdata.old.$$"   # stale cluster from an earlier run: moved aside, never deleted
  rnd 12 > "$S/pgpw"; rnd 12 > "$S/apppw"
  umask 077
  cat > "$S/stack.vars" <<ENV
export E2E_BASE_URL=http://127.0.0.1:$WEBP
export E2E_API_URL=http://127.0.0.1:$APIP
export E2E_PG_PORT=$PGP
export E2E_DB_SUPER_URL='postgres://postgres:$(cat "$S/pgpw")@127.0.0.1:$PGP/tri?sslmode=disable'
export E2E_DB_APP_URL='postgres://tricognita_app:$(cat "$S/apppw")@127.0.0.1:$PGP/tri?sslmode=disable'
export SENTINEL_JIT_SECRET=$(rnd 32)
export SESSION_SECRET=$(rnd 32)
export INTERNAL_SERVICE_KEY=$(rnd 24)
export ADMIN_API_KEY=$(rnd 24)
export IDENTITY_MFA_KEYS="t1:$(head -c 32 /dev/urandom | base64)"
# Credential sealing key: exactly 32 random bytes, base64 (the API refuses any other format and then refuses credential writes).
export CREDENTIAL_MASTER_KEY="$(head -c 32 /dev/urandom | base64)"
export E2E_PLATFORM_EMAIL=platform.admin@e2e.test
export E2E_PLATFORM_BOOT_PW=$(rnd 10)Aa1
ENV
fi
# shellcheck disable=SC1091
. "$S/stack.vars"
if ! "$PGB/pg_isready" -h 127.0.0.1 -p "$PGP" >/dev/null 2>&1; then
  if [ ! -d "$S/pgdata" ]; then
    "$PGB/initdb" -D "$S/pgdata" -U postgres --pwfile="$S/pgpw" -A scram-sha-256 >/dev/null
  fi
  "$PGB/pg_ctl" -D "$S/pgdata" -o "-p $PGP -c listen_addresses=127.0.0.1 -c unix_socket_directories=$SOCK" -l "$S/pg.log" -w start >/dev/null
fi
# The disposable database is provisioned once per migration set. A database built before the Go repo gained a newer
# migration is rebuilt: reusing it silently ran the suite against an older schema (042 was missing for a run).
NEWEST_MIGRATION=$(ls "$E2E_GO_REPO/api/db/migrations" | grep -E '^[0-9]{3}_.*\.sql$' | sort | tail -1)
if [ "$(cat "$S/provisioned-through" 2>/dev/null)" != "$NEWEST_MIGRATION" ]; then
  PGPASSWORD=$(cat "$S/pgpw") psql -h 127.0.0.1 -p "$PGP" -U postgres -d postgres -qc 'drop database if exists tri with (force)'
fi
if ! PGPASSWORD=$(cat "$S/pgpw") psql -h 127.0.0.1 -p "$PGP" -U postgres -d tri -c 'select 1' >/dev/null 2>&1; then
  PGPASSWORD=$(cat "$S/pgpw") psql -h 127.0.0.1 -p "$PGP" -U postgres -d postgres -qc 'create database tri'
  rm -f "$S/provisioned-through"
  RUNTIME_ROLE_PASSWORD=$(cat "$S/apppw") "$E2E_GO_REPO/scripts/ci/provision-db.sh" "$E2E_DB_SUPER_URL" >"$S/provision.log" 2>&1 || { tail -5 "$S/provision.log" >&2; exit 1; }
  echo "$NEWEST_MIGRATION" > "$S/provisioned-through"
fi
echo "db provisioned through $(cat "$S/provisioned-through")"
(cd "$E2E_GO_REPO/api" && go build -o "$S/tri-api" .)
pkill -f "$S/tri-api" 2>/dev/null || true
GOENV=(RLS_ENFORCE=true REDIS_FAIL_OPEN=true DATABASE_URL="$E2E_DB_APP_URL" ADMIN_API_KEY="$ADMIN_API_KEY"
  INTERNAL_SERVICE_KEY="$INTERNAL_SERVICE_KEY" SENTINEL_JIT_SECRET="$SENTINEL_JIT_SECRET"
  IDENTITY_MFA_KEYS="$IDENTITY_MFA_KEYS" CREDENTIAL_MASTER_KEY="$CREDENTIAL_MASTER_KEY" MIGRATE_ON_BOOT=false PORT="$APIP"
  IP_RATE_LIMIT_RPS=1000 IP_RATE_LIMIT_BURST=5000)
# Go and the BFF must share ONE Redis (contract §9.3): the BFF's sign-out writes jti:rev:<jti> and Go reads it. Without
# this, Go has no revocation store and a captured token outlives sign-out (spec 32f catches that).
if [ -n "${E2E_REDIS_REST_URL:-}" ]; then
  GOENV+=(UPSTASH_REDIS_REST_URL="$E2E_REDIS_REST_URL" UPSTASH_REDIS_REST_TOKEN="$E2E_REDIS_REST_TOKEN")
  # With Redis, Go switches to its Redis fixed-window limiter (per minute, per IP). Every request in this harness comes
  # from 127.0.0.1, so its production defaults throttle the whole suite (run 2: cascading 429s from spec 50 on). Raised
  # here for the disposable stack only, like IP_RATE_LIMIT_RPS above. No E2E test asserts a Go 429 (BFF limiters only).
  GOENV+=(RL_IP_LIMIT=100000 RL_READ_LIMIT=100000 RL_WRITE_LIMIT=100000)
  # Go's anomaly lock (anomaly.go: 5 auth failures/min per client IP -> 15-minute lock) is live once Go has Redis.
  # Production has a proxy layer in front of Go; here the loopback is the trusted proxy so a direct test caller can
  # present its own address (e2e/support/go.ts) and its deliberate failures do not lock out the BFF (127.0.0.1).
  GOENV+=(TRUSTED_PROXY_CIDRS=127.0.0.1/32)
fi
# first run: create the platform ADMIN (explicit audited command; refuses if one exists)
if [ "$(PGPASSWORD=$(cat "$S/pgpw") psql -h 127.0.0.1 -p "$PGP" -U postgres -d tri -tAc "select count(*) from users where role='ADMIN'")" = "0" ]; then
  env "${GOENV[@]}" BOOTSTRAP_ADMIN_EMAIL="$E2E_PLATFORM_EMAIL" BOOTSTRAP_ADMIN_PASSWORD="$E2E_PLATFORM_BOOT_PW" "$S/tri-api" -bootstrap-admin >"$S/bootstrap.log" 2>&1 || { tail -3 "$S/bootstrap.log" >&2; exit 1; }
fi
nohup env "${GOENV[@]}" "$S/tri-api" >"$S/api.log" 2>&1 &
for i in $(seq 40); do curl -sf -m 2 "$E2E_API_URL/healthz" >/dev/null && break; sleep 1; done
curl -sf -m 2 "$E2E_API_URL/healthz" >/dev/null || { echo "api did not start" >&2; tail -5 "$S/api.log" >&2; exit 1; }
echo "api up $E2E_API_URL"
pkill -f "next dev -p $WEBP" 2>/dev/null || true
cd "$FE"
nohup env SENTINEL_JIT_SECRET="$SENTINEL_JIT_SECRET" SESSION_SECRET="$SESSION_SECRET" \
  SENTINEL_API_URL="$E2E_API_URL" \
  INTERNAL_SERVICE_KEY="$INTERNAL_SERVICE_KEY" IDENTITY_SOURCE=postgres NEXT_PUBLIC_DATA_SOURCE=api \
  CSRF_DEV_ORIGINS="$E2E_BASE_URL" NEXT_PUBLIC_DEMO_MODE=false \
  BFF_EDGE_SECRET="${E2E_EDGE_SECRET:-e2e-edge-secret-not-a-real-secret}" \
  ${E2E_REDIS_REST_URL:+UPSTASH_REDIS_REST_URL="$E2E_REDIS_REST_URL" UPSTASH_REDIS_REST_TOKEN="$E2E_REDIS_REST_TOKEN"} \
  REVOCATION_FAIL_CLOSED="$([ -n "${E2E_REDIS_REST_URL:-}" ] && echo true || echo false)" \
  npx next dev -p "$WEBP" -H 127.0.0.1 >"$S/web.log" 2>&1 &
for i in $(seq 90); do curl -s -m 3 -o /dev/null "$E2E_BASE_URL/login" && break; sleep 1; done
curl -s -m 20 -o /dev/null -w 'web /login -> %{http_code}\n' "$E2E_BASE_URL/login"
