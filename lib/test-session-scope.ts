/**
 * Test helper: run code inside a genuine Next.js request scope that carries a REAL signed session cookie.
 *
 * users-go mints the acting token from `cookies()` + `verifySession()`. Tests must not bypass that contract
 * (no stubbed session, no skipped verification), so this signs a session with the product's own signSession and
 * exposes it through Next's own request store, exactly where `cookies()` reads it. A missing or invalid session
 * still fails closed; use `withoutSession` to prove that.
 *
 * Requires SESSION_SECRET and SENTINEL_JIT_SECRET in the environment (set by the calling test).
 */
import { AsyncLocalStorage } from "node:async_hooks";

type Role = Parameters<typeof import("./auth").signSession>[1];

async function runInRequest<T>(cookieHeader: string, fn: () => Promise<T>): Promise<T> {
  // Next's server bootstrap sets this global; its request store needs it. Must exist before the store module loads.
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
  const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external");
  const { RequestCookies } = await import("next/dist/compiled/@edge-runtime/cookies");
  const cookies = new RequestCookies(new Headers(cookieHeader ? { cookie: cookieHeader } : {}));
  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
  const unit = { type: "request", phase: "render", cookies, userspaceMutableCookies: cookies } as unknown;
  // cookies() needs both the work store (render context) and the work-unit store (the request).
  const work = { route: "/idtest", page: "/idtest", forceStatic: false, dynamicShouldError: false, isStaticGeneration: false } as unknown;
  return workAsyncStorage.run(work as never, () => workUnitAsyncStorage.run(unit as never, fn));
}

export async function asSession<T>(
  s: { email: string; role: Role; tenantId: string; mfa?: boolean },
  fn: () => Promise<T>,
): Promise<T> {
  const { signSession, sessionCookieName } = await import("./auth");
  const token = await signSession(s.email, s.role, s.tenantId, "", false, s.mfa ?? false);
  return runInRequest(`${sessionCookieName()}=${token}`, fn);
}

/**
 * A local stand-in for the Upstash REST endpoint, so the REAL JTI-revocation check in verifySession runs (it fails
 * closed when Redis is unreachable, as it must). Answers GET with "not revoked" unless the key is in `revoked`.
 * Local only: it binds 127.0.0.1 and is pointed at via UPSTASH_REDIS_REST_URL by the calling test.
 */
export async function startFakeRedis(revoked: Set<string> = new Set()): Promise<{ url: string; close: () => Promise<void>; commands: string[][] }> {
  const http = await import("node:http");
  const commands: string[][] = [];
  const answer = (cmd: unknown): { result: unknown } => {
    const c = Array.isArray(cmd) ? cmd.map(String) : [];
    commands.push(c);
    if ((c[0] ?? "").toUpperCase() === "GET") return { result: revoked.has(c[1]) ? "1" : null };
    return { result: null };
  };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      let body: unknown = [];
      try { body = JSON.parse(raw || "[]"); } catch { /* empty */ }
      const pipeline = Array.isArray(body) && Array.isArray((body as unknown[])[0]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(pipeline ? (body as unknown[]).map(answer) : answer(body)));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  // The product's 1.5 s limit is not under test here. On a busy machine this process may answer itself later than that.
  process.env.REDIS_TIMEOUT_MS ??= "10000";
  const port = (server.address() as import("node:net").AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, commands, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A request with no session cookie: acting calls must fail closed. */
export function withoutSession<T>(fn: () => Promise<T>): Promise<T> {
  return runInRequest("", fn);
}
