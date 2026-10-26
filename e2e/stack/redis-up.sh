#!/usr/bin/env bash
# Disposable Redis behind an Upstash-compatible REST gateway (the BFF speaks the Upstash REST protocol).
# Local only: bound to 127.0.0.1, random token, containers are named per port and removed by redis-down.sh.
# Prints `export` lines for up.sh; the token is generated, never a real credential.
set -euo pipefail
P=${E2E_REDIS_PORT:-18492}; N=e2e-redis-$P
docker rm -f "$N" "$N-rest" >/dev/null 2>&1 || true
docker network rm "$N" >/dev/null 2>&1 || true
docker network create "$N" >/dev/null
TOK=$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)
docker run -d --name "$N" --network "$N" --network-alias redis redis:7.4-alpine redis-server --save "" --appendonly no >/dev/null
docker run -d --name "$N-rest" --network "$N" -p 127.0.0.1:$P:80 -e SRH_MODE=env -e SRH_TOKEN="$TOK" -e SRH_CONNECTION_STRING="redis://redis:6379" hiett/serverless-redis-http:latest >/dev/null
for i in $(seq 30); do curl -sf -m 2 -H "Authorization: Bearer $TOK" "http://127.0.0.1:$P/ping" >/dev/null 2>&1 && break || curl -sf -m 2 -X POST -H "Authorization: Bearer $TOK" -d '["PING"]' "http://127.0.0.1:$P" 2>/dev/null | grep -q PONG && break; sleep 1; done
echo "export E2E_REDIS_REST_URL=http://127.0.0.1:$P E2E_REDIS_REST_TOKEN=$TOK"
