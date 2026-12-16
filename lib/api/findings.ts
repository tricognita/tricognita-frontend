import type { CloudAccount, Control, ControlResult, Finding, Resource } from "@/lib/domain";
import { NotImplementedError } from "@/lib/data/types";
import { apiGet } from "./client";
import { fetchControlHistory, fetchControlResultsWithResources, fetchControls } from "./controls";

/**
 * Findings, as the product defines them: one resource currently failing one control.
 *
 * The backend has no separate findings store for the product; the control results
 * ARE the findings, so they are derived here from the persisted results rather than
 * invented. A finding exists only while its latest result is FAIL; a resource that
 * later passes is simply no longer listed (resolution history is the control history).
 * firstSeenAt is the start of the current unbroken run of FAIL results for that
 * resource, from the recorded history, so it is never earlier than what was observed.
 * Remediation steps are not held by the backend, so none are shown.
 */

const findingId = (controlId: string, resourceId: string) => `${controlId}::${resourceId}`;

/**
 * AUD-20: one request to the API's own derivation (GET /api/findings/controls), so the list here is the list an
 * API caller gets. The controls request supplies the name, severity and exception state the UI already shows. An
 * API that predates the endpoint (404) falls back to the per-control derivation below.
 */
export async function fetchFindings(): Promise<Finding[]> {
  const controlsP = fetchControls(); // in parallel with the findings request
  controlsP.catch(() => undefined); // its failure is reported where it is awaited, never as an unhandled rejection
  let body: { findings: Array<Record<string, unknown>> };
  try {
    body = await apiGet<typeof body>("/api/findings/controls", "findings");
  } catch (e) {
    if (e instanceof NotImplementedError) return fetchFindingsPerControl();
    throw e;
  }
  return mapControlFindings(body.findings, await controlsP);
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function safeHttpsUrl(v: unknown): string | undefined {
  const raw = str(v).trim();
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function hydrateStepsFromDto(r: Record<string, unknown>, guidance: string | undefined): Finding["remediationSteps"] {
  if (Array.isArray(r.remediationSteps)) {
    const parsed = r.remediationSteps
      .map((item, idx) => {
        if (!item || typeof item !== "object") return null;
        const step = item as Record<string, unknown>;
        const instruction = str(step.instruction).trim();
        if (!instruction) return null;
        return {
          order: typeof step.order === "number" ? step.order : idx + 1,
          instruction,
          ...(str(step.console).trim() ? { console: str(step.console).trim() } : {}),
          ...(str(step.cli).trim() ? { cli: str(step.cli).trim() } : {}),
          ...(str(step.iac).trim() ? { iac: str(step.iac).trim() } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (parsed.length > 0) return parsed;
  }
  if (guidance) {
    return [{ order: 1, instruction: guidance }];
  }
  return [];
}

export function mapControlFindings(rows: Array<Record<string, unknown>>, controls: Control[]): Finding[] {
  const byId = new Map(controls.map((c) => [c.id, c]));
  return rows.map((r) => {
    const controlId = str(r.controlId);
    const res = (r.resource ?? {}) as Record<string, unknown>;
    const c = byId.get(controlId);
    const apiGuidance = str(r.remediationText || r.remediation_text || r.guidance).trim() || undefined;
    const guidance = apiGuidance ?? (c?.expectedState ? c.expectedState : undefined);
    const remediationUrl = safeHttpsUrl(r.remediationUrl ?? r.remediation_url ?? r.referenceUrl);
    return {
      id: str(r.id),
      controlId,
      resourceId: str(res.id),
      title: `${c?.name ?? (str(r.controlName) || controlId)}: ${str(res.label) || "resource"}`,
      severity: (c?.severity ?? str(r.severity)) as Finding["severity"],
      status: c?.exception ? "EXCEPTION" : "OPEN",
      firstSeenAt: str(r.firstSeenAt),
      lastSeenAt: str(r.lastSeenAt),
      remediationSteps: hydrateStepsFromDto(r, apiGuidance),
      remediationText: guidance,
      remediationUrl,
      observed: str(r.observed) || undefined,
      expected: str(r.expected) || c?.expectedState || undefined,
      controlName: c?.name ?? (str(r.controlName) || undefined),
    };
  });
}

/**
 * The resource's account. Resource ids carry only a masked account number ("•••• 1234"), so the account is the one
 * of the same provider whose masked number ends the same way, and only when exactly one does (AUD-25: the detail
 * page showed "—" because it compared against the credential id).
 */
export function accountForResource(resource: Pick<Resource, "accountId" | "provider"> | undefined, accounts: CloudAccount[] | undefined): CloudAccount | undefined {
  if (!resource || !accounts) return undefined;
  const tail = (s: string) => s.replace(/[^0-9A-Za-z]/g, "").slice(-4).toLowerCase();
  const want = tail(resource.accountId);
  if (want.length < 4) return undefined;
  const hits = accounts.filter((a) => a.provider === resource.provider && tail(a.accountIdMasked) === want);
  return hits.length === 1 ? hits[0] : undefined;
}

async function fetchFindingsPerControl(): Promise<Finding[]> {
  const controls = await fetchControls();
  const failing = controls.filter((c) => c.resourcesFailing > 0);
  if (failing.length === 0) return [];
  const resourceById = new Map<string, Resource>();

  // One results request and one history request per FAILING control only.
  const perControl = await Promise.all(
    failing.map(async (c: Control) => {
      const [{ results: current, resources }, history] = await Promise.all([
        fetchControlResultsWithResources(c.id),
        fetchControlHistory(c.id),
      ]);
      for (const r of resources) resourceById.set(r.id, r);
      return { control: c, current, history };
    }),
  );

  const out: Finding[] = [];
  for (const { control, current, history } of perControl) {
    for (const r of current) {
      if (r.status !== "FAIL") continue;
      out.push({
        id: findingId(control.id, r.resourceId),
        controlId: control.id,
        resourceId: r.resourceId,
        title: `${control.name}: ${resourceById.get(r.resourceId)?.label ?? "resource"}`,
        controlName: control.name,
        severity: control.severity,
        status: control.exception ? "EXCEPTION" : "OPEN",
        firstSeenAt: firstSeen(history, r),
        lastSeenAt: r.checkedAt,
        remediationSteps: [],
        remediationText: control.expectedState || undefined,
        expected: control.expectedState || undefined,
      });
    }
  }
  return out;
}

function firstSeen(history: ControlResult[], latest: ControlResult): string {
  // History is newest first; walk back while the resource kept failing.
  let first = latest.checkedAt;
  for (const h of history) {
    if (h.resourceId !== latest.resourceId) continue;
    if (h.status !== "FAIL") break;
    first = h.checkedAt;
  }
  return first;
}

export async function fetchFinding(id: string): Promise<Finding | null> {
  return (await fetchFindings()).find((f) => f.id === id) ?? null;
}
