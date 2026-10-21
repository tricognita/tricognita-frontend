#!/usr/bin/env bash
# Builds the Go source tree the E2E stack runs: the Go worktree at HEAD plus tenant-slug-shim.diff
# (identity verify/profile return the tenant SLUG, which the BFF platform checks compare against).
# The diff is a reproduction aid for finding F1 in handoffs/E.md, not a proposed fix.
set -euo pipefail
GO=${1:?go worktree}; OUT=${2:?output dir}
mkdir -p "$OUT"; git -C "$GO" archive HEAD | tar -x -C "$OUT"
patch -s "$OUT/api/identity.go" "$(dirname "$0")/tenant-slug-shim.diff"
