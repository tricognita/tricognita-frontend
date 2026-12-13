# Frontend auth hardening and Go integration: handoff (2026-11-08/09, updated 2026-11-11)

| | |
|---|---|
| Repository | `NITHISH282620/tricognita-frontend` (**private**). The public `tricognita/tricognita-frontend` was not touched |
| Branch | `claude/frontend-auth-hardening-2026-11-08` |
| Base | `rc/private-beta-frontend-2026-11-08` @ `3b36b81ba481ff58f2abf3cf024d1548eabe18b2` |
| **Current frontend release candidate** | `a7103c8d291e9a78a65ba6f82971c040a07b3692` (open-redirect fix) plus the documentation-only commit carrying this update. See §0 |
| **Current backend release candidate** | `246dabfcaa156d2cf6f421fc98cfda0e8240c155`, branch `fix/staging-security-readiness-2026-11-11` on `tricognita/tricognita` (private); image `tricognita-api:rc-246dabfcaa15` = `sha256:57ceef7e3f9338c174a774c75b8bb09fca162382b3fb3c959fcdc3ae59dfb477`. See §0 |
| Original head (2026-11-09) | `e7e5c45862efd93ef63962c5bb77fae343a2f154`, the commit that added this document; its parent `a9258520b3f07d4c29c6c3cbf01f8cd4df19f417` is the tree verified by E2E run 4 |
| Backend tested against (2026-11-08/09, historical) | local merge of PR #71 (`4996d08a`) + PR #72 (`e736fc4f`) = `bfa12019` (local branch `local/go-71-plus-72-2026-11-08`; neither PR modified). Later runs used newer backends: §0 |
| Production decision | **NO-GO** (section 9) |

Nothing was deployed. No production Redis, database or secret was read or written. `tricognita:email:logs` and
`tricognita:datasets:v1` are untouched.

## 0. Update 2026-11-11: current release candidates and later verification

Sections 1-10 below are the 2026-11-08/09 record and are kept as written; where a statement there is superseded, it
carries a pointer here. Evidence files are under `artifacts/work-2026-10-19/evidence/D/` on the founder's machine.

**Authenticated E2E history** (all: real Go API, disposable Postgres 16 + Redis shared with the BFF, 221 tests):

| Date (UTC) | Frontend | Backend | Result | Evidence |
|---|---|---|---|---|
| 2026-11-09 07:16 ("run 4") | tree `a9258520` | `bfa12019` (local #71+#72 merge) | 221 passed, exit 0 | `run-auth-2026-11-08.e2e4.log` (first line records the tree) |
| 2026-11-09 09:17 | `e7e5c45` | `7f339236` (`release/staging-api-2026-11-09`: #71 + #72 + #75) | 221 passed, exit 0 | `run-staging-rc-7f339236.e2e.log`. The log has no SHA header; the frontend SHA is inferred: `e7e5c45` was the branch head from 07:31 on 11-09 until `a7103c8` on 11-11 |
| 2026-11-11 10:37 | `a7103c8` | `e445d1aa` | 221 passed, exit 0 | `run-sec-readiness-2026-11-11.e2e.log` (first line records both SHAs) |

**No E2E run used backend `246dabfc` itself.** `246dabfc` differs from `e445d1aa` only in `Dockerfile` (the Go builder
pin 1.26.10 -> 1.26.11, for GO-2026-6859); the E2E stack builds the API from source with go1.26.10. The application
source tested on 11-11 is therefore identical to the candidate's, but the go1.26.11 binary was exercised by the Go
suite, not by Playwright.

**Backend candidate `246dabfc`** (`e445d1aa` + the toolchain bump), verified:
- Migration 043: audit_logs strict tenant isolation (NULL/blank tenant rows no longer visible to every tenant; new
  tenant-less rows refused for every role; existing rows not rewritten; slug `system` reserved).
- `sentinel-api -migrate-only`: owner DDL applied by the release binary itself (same schema as the CI chain).
- D4 (section 1) **closed**: `TestActualFrontendMinter_AgainstGo` runs the real minter built from this branch
  (`FRONTEND_DIR` -> `scripts/ci/build-bff-minter.sh`) and is now a strict acceptance test: accepted for a Postgres user
  with the session's `sat` + `jti`, and the minter refuses to mint without them.
- Full Go suite on `246dabfc` with go1.26.11, PostgreSQL 18 (Neon's version), `-race`, real minter: exit 0, 1834
  passed, 0 failed, 0 data races; 11 skipped (10 live AWS/Azure without credentials, 1 schema-impossible).
  Evidence: `go-full-pg18-go12611-246dabfc.txt`.
- Image built from exactly `246dabfc` (`git archive`), go1.26.11, revision embedded in the binary; provenance:
  `release-provenance-246dabfc.txt`.
- govulncheck on the backend: GO-2026-6859 (net/http, reachable) **fixed** by go1.26.11; GO-2026-6909 (SAML)
  unchanged: unreachable (all SSO routes answer 501 before any SAML code), SAML must stay disabled (§7).

**Frontend candidate `a7103c8`:**
- Fixes a post-login **open redirect**: `?next=/%09/evil.com` (tab/newline is stripped by browsers) sent a freshly
  signed-in user to another origin. `lib/safe-next.ts` + regression tests `lib/contracts/safe-next.test.ts`.
- `tsc` exit 0; eslint 0 errors, 30 warnings (unchanged); unit 670 passed / 2 failed and identity 33 passed / 5
  failed, the failures identical on the untouched baseline `3b36b81`; `next build` exit 0, 114/114 pages
  (`build-fe-a7103c8.log`); gitleaks clean.
- `npm audit --omit=dev` (2026-11-11): **2 low** (`fast-xml-parser` via `@aws-sdk/client-ses`, GHSA-474x-hrwr-fgx4,
  quadratic CPU on XML returned by AWS SES; compatible fix available, not applied in this RC). This supersedes the
  "0 vulnerabilities" result in §6. Dev tooling: 4 high, 9 moderate, 4 low.

**Still NO-GO for production and for private testers** until: the staging Neon branch exists and is provisioned with
`evidence/D/staging-db-provision.sh` v2 (pinned to `246dabfc` / `rc-246dabfcaa15`; the 2026-11-09 v1 instructions are
superseded), the image is pushed and its digest verified, staging is deployed and smoke-tested, AWS/Azure are validated
or explicitly excluded, and the founder-only checks in §9 are done. Stripe billing stays disabled (no event-id
idempotency, no cancellation handling, unknown emails create user rows).

## 1. Backend contract: verified, and where code and docs disagree

Read: `docs/02_Company/Backend/AUTH_CONTRACT_BFF_GO.md` (exists only on PR #71), PR #71's Go code (`4b3d5438`:
`parseJITClaims`, `sessionVoided`, `belongsToAnotherTenant`), PR #72 (`e736fc4f`: BFF contract guard, withdrawn
`/api/approvals`, dev-bypass refusal) and its `BFF_API_CONTRACT_MATRIX_2026-11-03.md`. Disagreements, reported before
implementing:

| # | Disagreement | Consequence | Handling |
|---|---|---|---|
| D1 | PR #72 does not contain PR #71's token enforcement (`sat` bounds, `jti` required) | #72 alone accepts user tokens without `jti` | tested against the local #71+#72 merge |
| D2 | The contract doc analyses the monorepo frontend (PR #70), not this RC | This RC already sent `sat`, but as the cookie's own `iat`, re-stamped on every refresh; it never sent `jti`; it kept an OIDC fallback | fixed to the contract (section 2) |
| D3 | #72's matrix says `sat = session.iat`; #71's doc says `sat = max(now, sessions_valid_after)` at sign-in, unchanged through refresh | `session.iat` defeats the cut-off after any refresh | implemented #71's definition (matches Go's check) |
| D4 | `TestActualFrontendMinter_AgainstGo` (#71) calls `getJitToken` without session `sat`/`jti`; `scripts/ci/build-bff-minter.sh` copies only `jit-token.ts` + `env.ts` | It cannot run the fixed minter (which now refuses to mint without both, and imports `lib/session-sat.ts`) | **backend follow-up**; E2E spec 32f is the replacement proof. **Closed 2026-11-11 (§0)** |
| D5 | Go's anomaly lock (`anomaly.go`) and Redis rate limiter only act when Go has Redis; earlier harnesses gave Go none | Neither was ever exercised end to end before this run | harness now shares Redis; spec 50b pins the lock's scope; see B6 |

## 2. Changes (commits on the branch)

| Commit | Summary |
|---|---|
| `d0c7070` | **auth**: session + refresh tokens carry the lineage `sat`; every JIT token carries session `sat` + `jti`; OIDC fallback and the unused, untenanted `issueJITToken` minter removed; refresh refuses a lineage older than the Go cut-off; logout 200 only when revocation reached the shared store (else 503 `{revoked:false}`, cookies kept so a retry works, UI says so); account deletion deactivates the Go identity (success only on Go 200, 503 on outage), then revokes this session |
| `3bb2ba0` | **bff**: `/api/remediate` no longer posts to withdrawn `/api/approvals` or reports failures as queued (409 `approval_flow_required`); `/api/approvals` 410 stub; admin platform shows "not available" instead of a fabricated "0 tenants"; **`/api/marketing/leads` was readable by ADMIN/SECOPS of any tenant: now platform-only** |
| `ca2861b` | **e2e**: spec 32f (contract against real Go); Go gets the BFF's Redis; spec 35 asserts `sat` survives rotation; a pre-`sat` refresh token's `at` no longer masks the lifetime reason |
| `a9a3a9e` | **bff**: identity-service 5xx/429/timeout -> login 503 `identity_unavailable` (was 500); 21 route handlers map a minter failure to 503 `session_check_unavailable` (the commit message says 18; the correct count is 21); spec 37b pins SSO as unavailable; harness rate limits |
| `a925852` | **e2e**: direct Go test callers present their own address; spec 50b pins the anomaly-lock scope |
| (this doc) | handoff |

Rollout effect: a session cookie issued before this build has no `sat` and is treated like an expired cookie (sign in
again, at most 15 minutes early). Old refresh tokens take `sat = at`, so a session that signed in before its account's
cut-off is refused at refresh, as Go would refuse its tokens.

## 3. Route audit (phase 4)

| Surface | Isolation | Result |
|---|---|---|
| `/api/leads` POST | public, rate-limited | ok |
| `/api/marketing/leads` | was any-tenant ADMIN/SECOPS | **fixed**: platform tenant only (handler, edge `PLATFORM_ONLY_API`, reviewed table); 503 instead of an empty list without a store |
| `/api/admin/{leads,feedback,exports/*}`, `/api/datasets*`, `/api/email-logs` | platform-only at the edge, ADMIN in handler | ok (edge-enforced) |
| `/api/feedback`, `/api/usage` | `session.tenantId` | ok |
| `/api/notifications` | platform ADMIN -> admin key; others -> own tenant key | ok |
| invites (`/api/auth/users`) | only the platform tenant may target another tenant | ok |
| Go-proxied (findings, compliance, controls, evidence, remediation, cloud accounts, assessments, ARIA, streams) | tenant from the signed token; no request-supplied tenant anywhere in BFF code | ok (Go RLS; E2E specs 38, 50) |
| Redis keys `tricognita:email:logs`, `tricognita:datasets:v1` | untouched; datasets `DELETE` remains a manual platform-ADMIN action | not retired (consumers remain) |

## 4. API compatibility (phase 5) and error classification

| Area | State |
|---|---|
| `/api/remediate` vs `/api/remediation` | `/api/remediate` = immediate config/hygiene fixes. Security-enhancing types -> 409; supported flow is `POST /api/remediation` -> approve (second person) -> execute |
| `/api/approvals` | Go 410; BFF 410 stub |
| 12 BFF paths with no Go route (ARIA ai-security x3, audit-trail, config/settings, graph, threat-intel, zero-trust x4, `/api/organizations`) | proxied, Go 404 passed through, no mock data. Build/hide/remove is a founder decision |
| SSO (OIDC and SAML) | **unsupported**: Go answers 501 `sso_not_available` on every entry point (`const ssoEnabled = false`); no BFF route (spec 37b) |
| Login with identity service down / shedding load | 503 `identity_unavailable` + `Retry-After` (was 500); wrong password stays 401; unexpected 4xx / missing `INTERNAL_SERVICE_KEY` stay 500 (unit tests `lib/identity-client.test.ts`) |
| Minter cannot vouch for the session (21 direct-minting routes) | 503 `session_check_unavailable`, same as `bff-upstream`/`bff-log`/`jit-secret`. `system-health(/e2e)` and `server-audit` already caught it |

## 5. Shared Redis revocation (phase 2)

| Property | Evidence | Result |
|---|---|---|
| Same key format | BFF `JTI_PREFIX = "jti:rev:"` (`lib/token-store.ts`); Go `jtiRevPrefix = "jti:rev:"` (`api/sessions.go`) | PASS (code) |
| Same instance (local) | `e2e/stack/up.sh` gives Go `UPSTASH_REDIS_REST_URL/TOKEN` = the BFF's; Go log `redis_init_ok` | PASS (local only) |
| Logout writes revocation; Go refuses a captured token afterwards | spec 32f: before logout 200; logout 200 `revoked:true`; after: Go 401 `token_revoked`; old cookie refused | PASS (run 4) |
| Before the harness fix | the same spec got **200 after logout**: Go had no Redis, so BFF logout never reached it | reproduced, fixed in harness |
| Redis outage, Go side | Go `TestRedisOutage_FailModeMatrix`, `TestRedisOutage_JITMiddleware_NonceAndJtiFailClosed`, and the DB-backed `TestBFFContract_RedisOutageFailsSafe` (13 Go tests, real Postgres, `go test exit=0`, 0 skipped) | PASS |
| Redis outage, BFF side | spec 91 (hung and refused Redis: 503 within a bound, recovery) | PASS (run 4) |
| Production | BFF and Go on the **same** Upstash, `REVOCATION_FAIL_CLOSED` on both | **NOT VERIFIED** (founder-only, section 9) |

## 6. Verification (final source tree as of 2026-11-09; later runs in §0)

| Authenticated E2E (final) | Result |
|---|---|
| Run | run 4, tree `a9258520b3f0` (clean apart from the generated `AGENTS.md` and this document), fresh disposable stack |
| Backend | real Go API, local #71+#72 merge `bfa12019`, Postgres 16 (migrations through 042), Redis shared with the BFF |
| Outcome | **PASS: 221 passed, 0 failed, 0 flaky, 0 skipped, 0 did not run; Playwright exit 0** (26.2 min) |
| Covers | sign-in, MFA, forced change/enrolment, refresh rotation + `sat` preservation, absolute lifetime, logout -> Go `token_revoked` (32f), account deletion, admin MFA/password reset voids, RBAC, cross-tenant reads/writes (38, 50), anomaly-lock scope (50b), SSO unavailable (37b), outage states (90, 91), dashboard panels, alert delivery |
| Not covered | live cloud providers; production configuration |

| Check | Command | Result |
|---|---|---|
| TypeScript | `tsc --noEmit` | PASS (exit 0) |
| ESLint | `eslint .` | PASS: 0 errors, 30 warnings (baseline 31). Warnings: 16 unused vars, 7 stale disable directives, 7 memo deps; none in files this branch changed for auth/BFF behaviour, none security-relevant |
| Unit | `npm test` | 666 pass, **2 fail**, 4 skipped (exit 1). The 2 (`production-data-guard`: data source / demo mode) **fail identically on the untouched baseline `3b36b81`** (657 pass, 2 fail): a child process `import()`s a `.ts` module and gets `undefined` under Node 22.23, a test-harness interop defect, not product code |
| Identity | `npm run test:identity` | 33 pass, **5 fail** (exit 1). The same 5 legacy Redis user-store tests fail on the baseline (27 pass, 5 fail); the new `session-sat.idtest.ts` 6/6 pass |
| Integration (Go side) | PR #72 static BFF contract tests against this frontend; Go SSO + route inventory tests; DB-backed BFF contract + Redis outage tests | PASS / PASS (10) / PASS (13) |
| Production build | `next build` | PASS (exit 0, 114/114 static pages) |
| Secret scan | gitleaks 8.30.1 on `3b36b81..HEAD` + this document | PASS (no leaks) |
| Runtime dependency audit | `npm audit --omit=dev` | PASS: 0 vulnerabilities (2026-11-09; 2 low on 2026-11-11, see §0) |
| Dev/build dependency audit | `npm audit` | 15 (4 high, 9 moderate, 2 low), all dev tooling. A **non-forced** `npm audit fix` (lockfile only, within existing ranges, checked in a scratch copy) clears all 4 high -> 9 (8 moderate, 1 low); the remaining 9 need `eslint-config-next@15.5.29`, a semver-major downgrade, not acceptable for Next 16. **Not applied** in this RC (it would invalidate the verified dependency set); recommended as a separate, re-verified PR. A Dependabot branch `eslint-config-next-16.3.8` also exists on the mirror |
| Go vulnerabilities | govulncheck v1.1.4 on the #71+#72 merge | 1 reachable-by-static-analysis (section 7); 3 in required modules, not called. On 2026-11-11 GO-2026-6859 (net/http) also appeared and is fixed in the current backend (§0) |

## 7. GO-2026-6909 (`github.com/crewjam/saml@v0.4.14`)

| Question | Answer (evidence) |
|---|---|
| In the binary? | **Yes**: `go version -m tri-api` lists `github.com/crewjam/saml v0.4.14` |
| Symbols called | `samlsp.New`, `samlsp.Middleware.ServeHTTP` -> `saml.ServiceProvider.ParseResponse` (`api/auth/sso.go:142`, `handleSAML`) |
| Route | `/api/auth/sso/saml/{tenant}/...` (plus OIDC `init`/`callback`, not SAML) |
| Enabled? | **No.** `const ssoEnabled = false` (a compile-time constant, not configuration); every SSO route is wrapped by `available()` which answers 501 `sso_not_available` before `handleSAML` runs. No `sso_configs` row can be created by the product |
| Reachable by untrusted callers? | The route is public, but processing is not reachable: live, unauthenticated GET/POST to the ACS and metadata paths, including a forged Issuer-less `SAMLResponse`, all answer 501 (spec 37b, Go `auth/sso_withdrawn_test.go`). The BFF has no SSO route |
| Mitigation by IdP / validation config? | None verified; none needed while the code path is unreachable |
| Upstream fix | None recorded in the advisory when checked; upgrading to an arbitrary version is **not** claimed as a fix |
| Disposition | **Mitigated for the pilot by withdrawal** (pinned by spec 37b + Go tests). **Release blocker for enabling SSO**: SAML must stay disabled until a fixed version exists or a reviewed mitigation does. Other authentication methods are unaffected |

## 8. Unsupported or unverified workflows

* SSO (OIDC, SAML): unavailable (section 7).
* The 12 BFF paths without a Go backend (section 4).
* Security-enhancing remediations from the legacy dashboard button: refused (409); use the remediation request flow.
* **Live AWS/Azure/GCP**: not run. No hosted test has connected a real cloud account; test-account keys were expected
  2026-10-10 and are not available to this session. Provider positive paths are covered by fakes only.
* Tenant inventory on the admin platform page: no Go endpoint (shown as "not available").

## 9. Production blockers (NO-GO)

1. **Founder-only production checks** (contract section 9): deployed Go build revision; `IDENTITY_SOURCE` on Vercel
   production/preview; **BFF and Go on the same Upstash instance** (without it, logout does not reach Go, as
   reproduced locally); `REVOCATION_FAIL_CLOSED` on Vercel and Fly; `SENTINEL_JIT_SECRET` equal on both
   (fingerprints only), `_PREV` unset; no other token minters; staging login -> read -> logout -> replay check.
2. **Deployment order**: this frontend must ship **before** the PR #71 Go build reaches an environment with
   `IDENTITY_SOURCE=postgres`; the reverse order answers 401 to every Postgres user.
3. **Backend PRs**: #71 and #72 are separate drafts; this RC was first verified against their local merge (later backend candidates and runs: §0). D4 (minter test
   harness) was open (closed 2026-11-11, §0). B3 (a subject with no users row is treated as a service principal) and B4 (replay headers are
   optional and unsent) are backend design decisions.
4. **B6 (new, backend)**: Go's anomaly lock keys on client IP. All BFF->Go traffic shares Vercel's egress addresses, so
   5 authentication failures per minute from the BFF (e.g. a signing-secret mismatch during rotation) would lock
   every user out of the API for 15 minutes. Needs an exemption or separate bucket for verified internal BFF traffic,
   or keying on subject. Not changed here (the Go API is not weakened to suit the frontend).
5. Production remains contained (API offline, deploy workflow disabled, Vercel auto-assign off), Cloudflare `/metrics`
   unverified, no secrets rotated, Neon paused: unchanged by this work.
6. Live cloud-provider validation (section 8).
7. SAML: must stay withdrawn (section 7).

## 10. Harness and evidence

* Stack: `artifacts/work-2026-10-19/evidence/D/stack-auth-2026-11-08.sh up|down`, run with `run-auth-2026-11-08.sh`
  (ports 55491/18491/13491/18492; disposable Postgres 16, Redis + REST gateway, both bound to 127.0.0.1).
* Harness-only settings (disposable stack): Go `REDIS_FAIL_OPEN=true` (dev flag: skips the startup ping; revocation
  reads still fail closed, as tested), `RL_*` limits raised and `TRUSTED_PROXY_CIDRS=127.0.0.1/32` (all requests come
  from one host). **None of these may be set in production.**
* E2E history: run 1 (213/215; source edited during it, not evidence); run 2 (149 passed, 56 failed: Go Redis rate
  limiter, harness); run 3 (151 passed, 56 failed, exit 1: Go anomaly lock on 127.0.0.1, harness); run 4 = final.
* Logs: `evidence/D/run-auth-2026-11-08.e2e{1,2,3,4}.log`, `build-auth-2026-11-09.log`,
  `govulncheck-go-71-72-2026-11-09.txt`, `go-bff-contract-db-71-72-2026-11-09.txt`.
