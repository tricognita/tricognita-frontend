import type { NextRequest } from "next/server";
import { GO_API } from "@/lib/jit-secret";
import { withOriginAuth } from "@/lib/origin-auth";
import { invalidPathParam, isSafeUpstreamPath, upstreamSegments } from "@/lib/upstream-path";

const GET_ONE_SEGMENTS = new Set([
  "controls",
  "verification-runs",
  "cloud-accounts",
  "drift",
  "reports",
  "scans",
  "engines",
  "alerts",
  "evidence",
  "openapi.json",
]);

const GET_TWO_SEGMENT_PREFIXES = new Map<string, Set<string>>([
  ["audit", new Set(["events"])],
  ["findings", new Set(["controls"])],
]);

/** Under /api/v1/code: what can be read, with the one view an item has. */
const CODE_VIEWS = new Map([["scans", "drift"], ["sboms", "export"], ["components", ""]]);

const SCAN_GET_SUBPATHS = new Set(["results", "export", "coverage"]);

const FORWARDED_REQ_HEADERS = [
  "Authorization",
  "X-API-Key",
  "Idempotency-Key",
  "X-Request-ID",
  "Content-Type",
  "Accept",
  "MCP-Protocol-Version",
] as const;

export interface V1ProxyDeps {
  fetchImpl?: typeof fetch;
  goApi?: string;
  env?: Record<string, string | undefined>;
}

/** POST-only paths: read-only tools for AI assistants, and a Kubernetes cluster report sent in. */
const POST_PATHS = new Set(["mcp", "k8s/audit"]);

type RouteMatch = "allow" | "method_not_allowed" | "not_found";

export function matchV1Route(method: string, segments: string[]): RouteMatch {
  const m = method.toUpperCase();
  if (POST_PATHS.has(segments.join("/"))) return m === "POST" ? "allow" : "method_not_allowed";
  if (segments[0] === "code") {
    const view = CODE_VIEWS.get(segments[1]);
    if (view === undefined || segments.length > 4 || (segments.length === 4 && segments[3] !== view) || (segments.length === 3 && view === "")) return "not_found";
    return m === "GET" || m === "HEAD" || (m === "POST" && segments.length === 2 && view !== "") ? "allow" : "method_not_allowed";
  }
  if (segments.length === 1) {
    const [a] = segments;
    if (!GET_ONE_SEGMENTS.has(a)) return "not_found";
    if (m === "GET" || m === "HEAD") return "allow";
    if (m === "POST" && a === "scans") return "allow";
    return "method_not_allowed";
  }
  if (segments.length === 2) {
    const [a, b] = segments;
    if (GET_TWO_SEGMENT_PREFIXES.get(a)?.has(b)) {
      return m === "GET" || m === "HEAD" ? "allow" : "method_not_allowed";
    }
    if (a === "scans" && b.length > 0) {
      return m === "GET" || m === "HEAD" ? "allow" : "method_not_allowed";
    }
    return "not_found";
  }
  if (segments.length === 3 && segments[0] === "scans" && segments[1].length > 0) {
    const sub = segments[2];
    if (sub === "cancel") {
      return m === "POST" ? "allow" : "method_not_allowed";
    }
    if (SCAN_GET_SUBPATHS.has(sub)) {
      return m === "GET" || m === "HEAD" ? "allow" : "method_not_allowed";
    }
  }
  return "not_found";
}

function hasApiKeyCredentials(headers: Headers): boolean {
  const apiKey = headers.get("x-api-key")?.trim();
  if (apiKey) return true;
  const auth = headers.get("authorization")?.trim() ?? "";
  return /^Bearer\s+\S+/i.test(auth);
}

export async function proxyV1(
  req: NextRequest,
  rawSegments?: string[],
  deps?: V1ProxyDeps,
): Promise<Response> {
  if (!rawSegments || rawSegments.length === 0) {
    return Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const segments = upstreamSegments(rawSegments);
  if (segments === null) return invalidPathParam();

  const match = matchV1Route(req.method, segments);
  if (match === "not_found") {
    return Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (match === "method_not_allowed") {
    return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { "Cache-Control": "no-store" } });
  }

  if (!hasApiKeyCredentials(req.headers)) {
    return Response.json(
      { error: "api_key_required", message: "Provide an API key via Authorization: Bearer or X-API-Key." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const upstreamPath = `/api/v1/${segments.join("/")}${req.nextUrl.search || ""}`;
  if (!isSafeUpstreamPath(upstreamPath)) {
    return invalidPathParam();
  }

  const goApi = deps?.goApi ?? GO_API;
  const targetUrl = `${goApi}${upstreamPath}`;

  const headers = new Headers();
  for (const h of FORWARDED_REQ_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }

  let body: ArrayBuffer | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    body = await req.arrayBuffer();
  }

  const init = withOriginAuth(
    targetUrl,
    {
      method: req.method,
      headers,
      body,
      redirect: "manual",
    },
    goApi,
    deps?.env ?? process.env,
  );

  try {
    const fetchImpl = deps?.fetchImpl ?? fetch;
    const res = await fetchImpl(targetUrl, init);
    const responseHeaders = new Headers();
    for (const h of ["Content-Type", "Content-Disposition", "Retry-After", "X-Request-ID", "MCP-Protocol-Version"]) {
      const v = res.headers.get(h);
      if (v) responseHeaders.set(h, v);
    }
    if (!responseHeaders.has("Content-Type")) {
      responseHeaders.set("Content-Type", "application/json");
    }
    responseHeaders.set("Cache-Control", "no-store");

    return new Response(res.body, {
      status: res.status,
      headers: responseHeaders,
    });
  } catch {
    return Response.json(
      { error: "Backend unreachable" },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
