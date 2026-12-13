import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, isDeniedError } from "./api/client";

test("only 401/403 are authorisation refusals; 5xx and unreachable (status 0) are outages", () => {
  assert.equal(isDeniedError(new ApiError(403, "x")), true);
  assert.equal(isDeniedError(new ApiError(401, "x")), true);
  for (const s of [0, 500, 502, 503, 504]) assert.equal(isDeniedError(new ApiError(s, "x")), false, String(s));
  assert.equal(isDeniedError(new Error("boom")), false);
});
