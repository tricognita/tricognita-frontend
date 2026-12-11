/**
 * Control surfaces. Returns domain types; DTOs never leave this folder.
 */

import type { Control, ControlResult, ControlStatus, Resource } from "@/lib/domain";
import { ApiError, apiGet, apiPost } from "./client";
import type { ControlDTO, ControlResultDTO, ResourceDTO } from "./dto/control";
import { toControl, toControlResult, toResource } from "./adapters/control";

let controlsInFlight: Promise<Control[]> | null = null;

/**
 * One catalogue request at a time (PERF-1): the findings list, a control lookup and the resources list all need the
 * catalogue on the same page load, and each request costs an upstream profile lookup at the edge. Callers that arrive
 * while a request is in flight share it; once it settles the next call asks again, so nothing is cached.
 */
export function fetchControls(): Promise<Control[]> {
  if (!controlsInFlight) {
    const p = apiGet<{ controls: ControlDTO[] }>("/api/controls", "controls")
      .then((body) => (body.controls ?? []).map(toControl))
      .finally(() => { if (controlsInFlight === p) controlsInFlight = null; });
    controlsInFlight = p;
  }
  return controlsInFlight;
}

export async function fetchControl(controlId: string): Promise<Control | null> {
  const all = await fetchControls();
  return all.find((c) => c.id === controlId) ?? null;
}

interface ResultsBody {
  results: ControlResultDTO[];
  resources: ResourceDTO[];
}

/** Current result per resource for one control. */
export async function fetchControlResults(controlId: string): Promise<ControlResult[]> {
  const body = await apiGet<ResultsBody>(
    `/api/controls/${encodeURIComponent(controlId)}/results`,
    "control results",
  );
  return (body.results ?? []).map(toControlResult);
}

/** Current results plus the resources they refer to, in one request. */
export async function fetchControlResultsWithResources(
  controlId: string,
): Promise<{ results: ControlResult[]; resources: Resource[] }> {
  const body = await apiGet<ResultsBody>(
    `/api/controls/${encodeURIComponent(controlId)}/results`,
    "control results",
  );
  return { results: (body.results ?? []).map(toControlResult), resources: (body.resources ?? []).map(toResource) };
}

/** Every recorded result for one control, newest first. */
export async function fetchControlHistory(controlId: string): Promise<ControlResult[]> {
  const body = await apiGet<ResultsBody>(
    `/api/controls/${encodeURIComponent(controlId)}/history`,
    "control history",
  );
  return (body.results ?? []).map(toControlResult);
}

/**
 * The resources the product knows about.
 *
 * There is no resource inventory endpoint: a resource is only visible to the
 * product because a control was evaluated against it. So the set is assembled
 * from the results of every evaluated control, de-duplicated by the opaque
 * reference the backend assigns. A resource nothing has evaluated is genuinely
 * not something this product can say anything about.
 */
export async function fetchResources(): Promise<Resource[]> {
  const controls = await fetchControls();
  const evaluated = controls.filter((c) => c.resourcesInScope > 0);
  const byID = new Map<string, Resource>();
  const bodies = await mapLimit(evaluated, RESULTS_CONCURRENCY, (c) =>
    getResultsWithRetry(c.id).then(
      (b) => b,
      () => null,
    ),
  );
  for (const body of bodies) {
    for (const dto of body?.resources ?? []) {
      if (!byID.has(dto.id)) byID.set(dto.id, toResource(dto));
    }
  }
  const resources = [...byID.values()];
  // A control whose results did not load would silently drop its resources, and every screen would show them
  // by bare reference as if that were all the product knew. Incomplete is an error, but it carries what did load.
  const failed = bodies.filter((b) => b === null).length;
  if (failed > 0) throw new PartialResourcesError(failed, evaluated.length, resources);
  return resources;
}

/** Thrown when some, not all, per-control result loads failed; `resources` is what did load. */
export class PartialResourcesError extends Error {
  constructor(
    readonly failed: number,
    total: number,
    readonly resources: Resource[],
  ) {
    super(
      `Resource names could not be loaded for ${failed} of ${total} ${total === 1 ? "control" : "controls"}.`,
    );
    this.name = "PartialResourcesError";
  }
}

/** Per-IP rate limits apply: never more than this many control-results requests in flight. */
const RESULTS_CONCURRENCY = 4;
const MAX_RETRY_WAIT_MS = 10_000;

/** One retry on 429, after the Retry-After the API gave (capped). */
async function getResultsWithRetry(controlId: string): Promise<ResultsBody> {
  const path = `/api/controls/${encodeURIComponent(controlId)}/results`;
  try {
    return await apiGet<ResultsBody>(path, "control results");
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 429) throw e;
    await new Promise((r) => setTimeout(r, Math.min((e.retryAfterSeconds ?? 1) * 1000, MAX_RETRY_WAIT_MS)));
    return apiGet<ResultsBody>(path, "control results");
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export interface VerifyNowResult {
  controlId: string;
  resourceId: string;
  verificationRunId: string;
  status: ControlStatus;
}

/**
 * verifyControl — "Verify now". resourceId is the same opaque id the
 * resources table already shows for this control; the backend resolves the
 * real target from its own persisted assessment data. This can legitimately
 * take close to two minutes against a live cloud account — the BFF route's
 * own timeout is set well above that, not the ~15s other reads use.
 */
export async function verifyControl(controlId: string, resourceId: string): Promise<VerifyNowResult> {
  return apiPost<VerifyNowResult>(
    `/api/controls/${encodeURIComponent(controlId)}/verify?resource=${encodeURIComponent(resourceId)}`,
    "verify this control now",
  );
}
