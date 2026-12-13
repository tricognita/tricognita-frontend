import test from "node:test";
import assert from "node:assert/strict";
import {
  ABSOLUTE_SESSION_SECONDS,
  REFRESH_TTL_SECONDS,
  FUTURE_SKEW_SECONDS,
  checkAbsoluteLifetime,
  cappedExpiry,
} from "./session-lifetime";

const DAY = 86_400;
const T0 = 1_800_000_000; // an arbitrary original-authentication time

test("the policy constants are the founder's: 30 days absolute, 7 days per refresh token", () => {
  assert.equal(ABSOLUTE_SESSION_SECONDS, 30 * DAY);
  assert.equal(REFRESH_TTL_SECONDS, 7 * DAY);
});

test("boundary: the deadline is exclusive, to the second", () => {
  const deadline = T0 + ABSOLUTE_SESSION_SECONDS;
  assert.deepEqual(checkAbsoluteLifetime(T0, T0), { ok: true, deadline });
  assert.deepEqual(checkAbsoluteLifetime(T0, deadline - 1), { ok: true, deadline });
  const at = checkAbsoluteLifetime(T0, deadline);
  assert.equal(at.ok, false);
  assert.equal(!at.ok && at.reason, "absolute_lifetime_exceeded");
  assert.equal(checkAbsoluteLifetime(T0, deadline + 1).ok, false);
  assert.equal(checkAbsoluteLifetime(T0, deadline + 400 * DAY).ok, false);
});

test("a missing, non-numeric, non-integer or non-positive auth time is refused, never guessed", () => {
  for (const bad of [undefined, null, 0, -5, 1.5, NaN, Infinity, "1800000000", {}, [], true, Number.MAX_SAFE_INTEGER + 2]) {
    const r = checkAbsoluteLifetime(bad, T0);
    assert.equal(r.ok, false, `accepted ${String(bad)}`);
    assert.equal(!r.ok && r.reason, "missing_auth_time", `reason for ${String(bad)}`);
  }
});

test("an auth time in the future is refused beyond the clock-skew allowance", () => {
  assert.equal(checkAbsoluteLifetime(T0 + FUTURE_SKEW_SECONDS, T0).ok, true);
  const r = checkAbsoluteLifetime(T0 + FUTURE_SKEW_SECONDS + 1, T0);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "future_auth_time");
});

test("a custom limit is honoured (used to exercise the boundary without waiting 30 days)", () => {
  assert.equal(checkAbsoluteLifetime(T0, T0 + 9, 10).ok, true);
  assert.equal(checkAbsoluteLifetime(T0, T0 + 10, 10).ok, false);
});

test("cappedExpiry: the normal TTL for a young session, the deadline for an old one, never later than either", () => {
  assert.equal(cappedExpiry(T0 + DAY, T0, REFRESH_TTL_SECONDS), T0 + DAY + REFRESH_TTL_SECONDS);
  const deadline = T0 + ABSOLUTE_SESSION_SECONDS;
  assert.equal(cappedExpiry(T0 + 28 * DAY, T0, REFRESH_TTL_SECONDS), deadline); // 28d + 7d would be 35d
  assert.equal(cappedExpiry(deadline - 1, T0, REFRESH_TTL_SECONDS), deadline);
  assert.equal(cappedExpiry(deadline, T0, REFRESH_TTL_SECONDS), deadline); // not later than the deadline: callers refuse first
  assert.equal(cappedExpiry(T0 + 28 * DAY, T0, 15 * 60), T0 + 28 * DAY + 15 * 60); // a 15-minute access token is unaffected
  assert.equal(cappedExpiry(deadline - 60, T0, 15 * 60), deadline); // a 15-minute access token minted 1 minute before the cap dies at the cap
});

// Simulates a client that refreshes on a schedule. Each rotation must (a) pass the lifetime check, (b) keep the SAME
// auth time, (c) get an expiry no later than the deadline. The first rotation at or after the deadline must fail
// whatever the schedule, and a token issued by the last good rotation must have died by then.
function simulate(everyDays: number, limit = ABSOLUTE_SESSION_SECONDS) {
  const at = T0;
  const deadline = at + limit;
  let now = T0;
  let exp = cappedExpiry(now, at, REFRESH_TTL_SECONDS, limit); // sign-in
  let rotations = 0;
  for (;;) {
    now += everyDays * DAY;
    if (now > exp) return { rotations, refusedBy: "token_expired" as const, now, deadline, lastExp: exp };
    const life = checkAbsoluteLifetime(at, now, limit);
    if (!life.ok) return { rotations, refusedBy: life.reason, now, deadline, lastExp: exp };
    exp = cappedExpiry(now, at, REFRESH_TTL_SECONDS, limit);
    assert.ok(exp <= deadline, "rotation extended the session past the deadline");
    rotations++;
    assert.ok(rotations < 1000, "runaway");
  }
}

test("repeated refresh never extends the session: every schedule ends at or before day 30", () => {
  for (const days of [1, 2, 3, 5, 6, 7]) {
    const r = simulate(days);
    assert.ok(r.now - T0 <= ABSOLUTE_SESSION_SECONDS + days * DAY, `${days}d schedule outlived the cap`);
    assert.ok(r.lastExp <= r.deadline, `${days}d schedule: last token outlived the deadline`);
    assert.ok(r.rotations >= 1);
  }
});

test("a client refreshing every 6 days gets 4 rotations (day 6,12,18,24) and is refused on day 30 exactly", () => {
  const r = simulate(6);
  assert.equal(r.rotations, 4);
  assert.equal(r.refusedBy, "absolute_lifetime_exceeded");
  assert.equal(r.now, T0 + 30 * DAY);
});

test("a client refreshing every 7 days (the token's whole life) is refused by token expiry at day 35 or earlier by the cap", () => {
  const r = simulate(7);
  assert.equal(r.rotations, 4); // days 7,14,21,28
  assert.ok(["token_expired", "absolute_lifetime_exceeded"].includes(r.refusedBy));
  assert.equal(r.lastExp, T0 + 30 * DAY, "the day-28 token must expire at the deadline, not at day 35");
});
