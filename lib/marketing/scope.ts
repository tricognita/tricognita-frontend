/**
 * What the Tricognita software supports today, stated plainly: which clouds,
 * what is manual and what is automated, what data is handled, and what is not
 * claimed. Rendered on /product#scope and linked from /security, /cloud and
 * the home page.
 *
 * Cloud support is read from the capability registry (capabilities.ts), never
 * restated: lib/marketing-scope.test.ts fails if a cloud's wording here
 * disagrees with its registry state. Basis: staging evidence of 2026-12-06
 * (Azure assessment of one real subscription with a Reader service principal).
 * Present tense is used only for what that evidence verified.
 */
import { capabilityById, CLOUDS, renderedState, type CloudEntry } from "./capabilities";
import { DATA_HANDLING } from "./company";
import { CERTIFICATION_STATEMENT, NOT_CLAIMED } from "./security";

export type CloudSupportLevel = "supported" | "not-yet-available" | "not-supported";

export interface CloudSupport {
  cloud: CloudEntry;
  level: CloudSupportLevel;
  label: string;
  detail: string;
}

/** The wording per cloud. Level is checked against the registry by the tests. */
const WORDING: Record<string, { level: CloudSupportLevel; label: string; detail: string }> = {
  aws: {
    level: "supported",
    label: "Supported, pre-release",
    detail:
      "Assessment of an AWS account from a cross-account ExternalId role: controls evaluated, findings with the value observed and the value expected, evidence records, re-checks on demand, and CSV or JSON export of findings. Run with founder-assisted onboarding.",
  },
  azure: {
    level: "not-yet-available",
    label: "Not yet available",
    detail:
      "Hosted Azure assessment is paused pending staging credential validation. Our engineers can deliver services on Azure (assessment, remediation, retainer), agreed per engagement.",
  },
  gcp: {
    level: "not-supported",
    label: "Not supported",
    detail: "The software does not support Google Cloud. It is planned and not validated.",
  },
};

export function cloudSupport(): CloudSupport[] {
  return CLOUDS.map((cloud) => {
    const w = WORDING[cloud.id];
    if (!w) throw new Error(`no support wording for cloud ${cloud.id}`);
    return { cloud, ...w };
  });
}

/** True when the registry says the software is offered (launching or available) on this cloud. */
export function registryOffersCloud(cloud: CloudEntry): boolean {
  const c = capabilityById(cloud.platformCapabilityId);
  if (!c) return false;
  const st = renderedState(c);
  return st === "launching" || st === "available";
}

export interface WorkSplit {
  task: string;
  who: "Software" | "Your team" | "Our engineers" | "Not offered";
  note: string;
}

export const MANUAL_VS_AUTOMATED: WorkSplit[] = [
  { task: "Evaluating AWS controls and listing findings", who: "Software", note: "Defined rules, run when you start a check." },
  { task: "Recording evidence and an audit trail", who: "Software", note: "Signed, linked records; every request, approval and change is logged." },
  { task: "Re-checking a control after a change", who: "Software", note: "Run on demand. A control that passed and now fails shows as drifted." },
  { task: "Exporting findings", who: "Software", note: "CSV or JSON." },
  { task: "Approving a proposed change", who: "Your team", note: "An authorised reviewer." },
  { task: "Applying a fix in your cloud", who: "Your team", note: "The software does not change your cloud. Our engineers help when you engage us." },
  { task: "Deciding what to fix first, and how", who: "Our engineers", note: "Remediation guidance comes from people in an engagement, not from the software." },
  { task: "Automated fixes", who: "Not offered", note: "Not available." },
  { task: "Scheduled re-checks and alerts", who: "Not offered", note: "Not available; the software re-checks when you ask." },
];

/** What data the software handles, in plain terms. */
export const DATA_HANDLED = [
  ...DATA_HANDLING,
  "Staging has been hosted on Vercel, Fly.io and Neon. Production hosting locations and data residency are not yet confirmed and are not promised.",
  "There is no automated retention policy yet. On request, data is deleted manually at the end of a pilot; evidence records are append-only, so deletion is an operator task.",
];

/** Re-exported so the scope section reads from one place. */
export { NOT_CLAIMED, CERTIFICATION_STATEMENT };

/** Status of the engine itself. The scan engine is never named or described beyond this. */
export const ENGINE_STATUS =
  "The assessment engine is pre-release. We run it in founder-assisted AWS pilots on one account at a time.";
