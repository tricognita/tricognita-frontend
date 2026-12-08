#!/usr/bin/env bash
P=${E2E_REDIS_PORT:-18492}; N=e2e-redis-$P
docker rm -f "$N" "$N-rest" >/dev/null 2>&1; docker network rm "$N" >/dev/null 2>&1; echo redis stopped
