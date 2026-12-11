/**
 * test-csrf-origins.ts — CSRF allowed-origin allowlist verification.
 *
 * Run from frontend/:  npx tsx test-csrf-origins.ts
 *
 * The repo has no unit-test runner; ad-hoc verification scripts are the
 * convention (see CLAUDE.md and test-authz-boundary.ts). This exercises
 * lib/csrf-origins.ts directly — the exact logic middleware.ts's CSRF guard
 * is built from — never a mocked copy of it.
 */
import {
  buildAllowedOrigins,
  isOriginAllowed,
  parseDevOrigins,
  PRODUCTION_ORIGINS,
  STAGING_ORIGIN,
  stagingOrigins,
} from "./lib/csrf-origins";

let failures = 0;
function check(name: string, cond: boolean) {
  if (!cond) {
    failures++;
    console.error("FAIL: " + name);
  }
}

// ── production/default origins accepted ─────────────────────────────────────
{
  const allowed = buildAllowedOrigins({ NODE_ENV: "production" });
  check("prod: apex origin accepted", isOriginAllowed("https://tricognita.com", allowed));
  check("prod: www origin accepted", isOriginAllowed("https://www.tricognita.com", allowed));

  const bare = buildAllowedOrigins({});
  const bareHasBothDefaults = PRODUCTION_ORIGINS.every((o) => bare.has(o));
  check("both production defaults present with no env at all", bareHasBothDefaults);
}

// ── localhost accepted only when explicitly configured ──────────────────────
{
  const configured = buildAllowedOrigins({
    NODE_ENV: "development",
    CSRF_DEV_ORIGINS: "http://localhost:3100,http://127.0.0.1:3100",
  });
  check("dev: localhost:3100 accepted when configured", isOriginAllowed("http://localhost:3100", configured));
  check("dev: 127.0.0.1:3100 accepted when configured", isOriginAllowed("http://127.0.0.1:3100", configured));
  check("dev: production origins still present alongside dev origins", isOriginAllowed("https://tricognita.com", configured));
}

// ── localhost rejected when not configured ───────────────────────────────────
{
  const unconfigured = buildAllowedOrigins({ NODE_ENV: "development" });
  check("dev: localhost rejected with CSRF_DEV_ORIGINS unset", !isOriginAllowed("http://localhost:3100", unconfigured));
  check("dev: parseDevOrigins returns nothing when unset", parseDevOrigins({ NODE_ENV: "development" }).length === 0);
}

// ── arbitrary origin rejected ─────────────────────────────────────────────────
{
  const configured = buildAllowedOrigins({
    NODE_ENV: "development",
    CSRF_DEV_ORIGINS: "http://localhost:3100",
  });
  check("arbitrary origin rejected even with dev origins configured", !isOriginAllowed("https://evil.example.com", configured));
  check("no origin header is never allowed", !isOriginAllowed(null, configured));
  check("wildcard origin string is never a literal match", !isOriginAllowed("*", configured));
}

// ── malformed/empty configuration fails closed ───────────────────────────────
{
  check("empty string → no dev origins", parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "" }).length === 0);
  check("wildcard entry dropped, not trusted", parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "*" }).length === 0);
  check("garbage string dropped, not trusted", parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "not a url at all" }).length === 0);
  check(
    "non-http(s) scheme dropped",
    parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "file:///etc/passwd,javascript:alert(1)" }).length === 0
  );
  check(
    "origin with a path is dropped, not truncated to its origin",
    parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "http://localhost:3100/some/path" }).length === 0
  );

  const mixedList = parseDevOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "not-a-url, http://localhost:3100" });
  const mixedListOk = mixedList.length === 1 && mixedList[0] === "http://localhost:3100";
  check("one malformed entry does not poison the whole list", mixedListOk);

  const malformedAllowed = buildAllowedOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "*, not a url" });
  const malformedOk = PRODUCTION_ORIGINS.every((o) => malformedAllowed.has(o)) && malformedAllowed.size === PRODUCTION_ORIGINS.length;
  check("malformed config still leaves production origins intact", malformedOk);
}

// ── production never inherits dev origins, even if the var is set there ─────
{
  const prodWithLeakedVar = buildAllowedOrigins({
    NODE_ENV: "production",
    CSRF_DEV_ORIGINS: "http://localhost:3100",
  });
  check("prod: CSRF_DEV_ORIGINS set anyway → localhost still rejected", !isOriginAllowed("http://localhost:3100", prodWithLeakedVar));
  check("prod: allowlist size unaffected by a leaked dev var", prodWithLeakedVar.size === PRODUCTION_ORIGINS.length);

  const leakedButProd = parseDevOrigins({ NODE_ENV: "production", CSRF_DEV_ORIGINS: "http://localhost:3100" });
  check("prod: parseDevOrigins itself returns nothing regardless of the var's content", leakedButProd.length === 0);
}

// ── exact scheme/host/port matching — no partial or prefix matches ──────────
{
  const allowed = buildAllowedOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: "http://localhost:3100" });
  check("wrong port rejected", !isOriginAllowed("http://localhost:9999", allowed));
  check("wrong scheme rejected", !isOriginAllowed("https://localhost:3100", allowed));
  check("subdomain of an allowed host is not implicitly trusted", !isOriginAllowed("https://evil.tricognita.com", allowed));
  check("prefix match is not a match", !isOriginAllowed("https://tricognita.com.evil.com", allowed));
}

// ── staging origin: exact literal, explicit flag only, production list untouched ─
{
  const STG = "https://staging.tricognita.com";
  const flagged = buildAllowedOrigins({ NODE_ENV: "production", TRICOGNITA_STAGING_ORIGIN: "true" });
  check("staging: exact staging origin accepted when flag is true (production build)", isOriginAllowed(STG, flagged));
  check("staging: production origins still accepted alongside", PRODUCTION_ORIGINS.every((o) => flagged.has(o)));
  check("staging: allowlist is exactly production + 1", flagged.size === PRODUCTION_ORIGINS.length + 1);
  check("staging: the exported constant is the literal staging origin", STAGING_ORIGIN === STG);

  // negative: flag absent / any value other than the exact string "true"
  check("staging: rejected with no flag (production)", !isOriginAllowed(STG, buildAllowedOrigins({ NODE_ENV: "production" })));
  check("staging: rejected with no flag (bare env)", !isOriginAllowed(STG, buildAllowedOrigins({})));
  for (const v of ["", "1", "TRUE", "True", " true", "true ", "yes", "false", "*"]) {
    check(`staging: flag value ${JSON.stringify(v)} does not enable it`, !isOriginAllowed(STG, buildAllowedOrigins({ NODE_ENV: "production", TRICOGNITA_STAGING_ORIGIN: v })));
  }
  check("staging: stagingOrigins() is empty unless exactly true", stagingOrigins({ TRICOGNITA_STAGING_ORIGIN: "1" }).length === 0);

  // negative: the flag enables ONE literal — no wildcard, no sibling, no lookalike
  for (const o of [
    "http://staging.tricognita.com",
    "https://staging.tricognita.com:8443",
    "https://staging.tricognita.com.evil.com",
    "https://evil-staging.tricognita.com",
    "https://api-staging.tricognita.com",
    "https://a.staging.tricognita.com",
    "https://preview.tricognita.com",
    "https://evil.example.com",
    "*",
  ]) {
    check(`staging flag on: ${o} still rejected`, !isOriginAllowed(o, flagged));
  }

  // the flag must not widen the production allowlist content, and CSRF_DEV_ORIGINS cannot add staging
  const noFlag = buildAllowedOrigins({ NODE_ENV: "production" });
  check("staging flag off: allowlist is exactly the production list", noFlag.size === PRODUCTION_ORIGINS.length && PRODUCTION_ORIGINS.every((o) => noFlag.has(o)));
  const viaDev = buildAllowedOrigins({ NODE_ENV: "development", CSRF_DEV_ORIGINS: STG });
  check("staging origin supplied via CSRF_DEV_ORIGINS is the dev path (not production)", isOriginAllowed(STG, viaDev));
  const prodViaDev = buildAllowedOrigins({ NODE_ENV: "production", CSRF_DEV_ORIGINS: STG });
  check("staging origin via CSRF_DEV_ORIGINS in production is ignored without the flag", !isOriginAllowed(STG, prodViaDev));
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("All CSRF origin allowlist checks passed.");
