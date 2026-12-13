/**
 * Test helper: load a lib module as a FRESH, independent instance (a separate serverless instance with its own
 * module state), on any supported Node runtime.
 *
 * Node 20 + tsx honours a `?tag=N` query to re-evaluate a module. Node >= 22.18 strips TypeScript natively and loads
 * `.ts` as CommonJS, where the query is ignored (one cache entry per file) and named exports arrive under `default`.
 * So: evict the module from the CommonJS cache, import it under a unique query, and normalise the namespace.
 */
import { createRequire } from "node:module";
import path from "node:path";

export function normaliseNamespace<T>(ns: unknown): T {
  const m = ns as Record<string, unknown> & { default?: unknown };
  const d = m.default;
  // Merge default's own members under the namespace so both shapes expose the same names.
  return (d && typeof d === "object" ? { ...(d as object), ...m } : m) as T;
}

export async function freshImport<T>(name: string, tag: string, n: number): Promise<T> {
  const req = createRequire(path.join(process.cwd(), "noop.js"));
  const cache = req.cache as Record<string, unknown>;
  for (const k of Object.keys(cache)) {
    if (k.endsWith(`${path.sep}lib${path.sep}${name}.ts`)) delete cache[k];
  }
  return normaliseNamespace<T>(await import(`./${name}?${tag}=${n}`));
}
