import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchUsers } from "./admin";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const respond = (status: number, body: unknown, ct = "application/json") =>
  (globalThis.fetch = (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": ct } })) as typeof fetch);

test("fetchUsers returns the list", async () => {
  respond(200, { users: [{ id: "u1", email: "a@b.test" }] });
  assert.equal((await fetchUsers()).length, 1);
});

test("fetchUsers: a success status with a wrong body is an error state, never a TypeError on .map", async () => {
  for (const body of [{ users: { a: 1 } }, { error: "identity_unavailable" }, {}, "<html>gateway</html>", null]) {
    respond(200, body as never, typeof body === "string" ? "text/html" : "application/json");
    await assert.rejects(fetchUsers(), (e: unknown) => e instanceof Error && !(e instanceof TypeError), JSON.stringify(body));
  }
});

test("fetchUsers: a 503 identity_unavailable body (with a request id) is a typed error the page can show", async () => {
  respond(503, { error: "identity_unavailable", message: "The identity service is not reachable right now.", requestId: "abc123def456" });
  await assert.rejects(fetchUsers(), (e: unknown) => e instanceof ApiError && !(e instanceof TypeError) && e.status === 503);
  respond(503, "<html>upstream timeout</html>", "text/html");
  await assert.rejects(fetchUsers(), (e: unknown) => e instanceof Error && !(e instanceof TypeError));
});
