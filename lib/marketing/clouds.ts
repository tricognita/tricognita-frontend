/**
 * Cloud pages: /cloud and /cloud/<slug> (Website Rebuild Plan Rev B.1 §19 and
 * Rev A §22.4). States are never written here: a service's state on a cloud
 * and an ARIA capability's state on a cloud are derived from the registry in
 * lib/marketing/capabilities.ts, so a cloud can never look more ready than
 * the registry allows.
 */
import {
  capabilityById,
  CLOUDS,
  PRODUCT_CAPABILITIES,
  PRODUCT_DISPLAY_NAME,
  publicCapabilities,
  renderedState,
  SERVICES,
  type Capability,
  type CloudEntry,
  type CloudId,
  type PublicState,
} from "./capabilities";

const RANK: Record<PublicState, number> = { deferred: 0, planned: 1, launching: 2, available: 3 };

/** The less ready of two states. */
export function weaker(a: PublicState, b: PublicState): PublicState {
  return RANK[a] <= RANK[b] ? a : b;
}

export function cloudById(id: CloudId): CloudEntry {
  const c = CLOUDS.find((x) => x.id === id);
  if (!c) throw new Error(`cloud ${id} is missing from the registry`);
  return c;
}

export function cloudHref(cloud: CloudEntry): string {
  return `/cloud/${cloud.slug}`;
}

/**
 * A service's state on one cloud: null if the service does not cover that
 * cloud, otherwise the weaker of the service's state and the cloud's.
 */
export function serviceStateOnCloud(service: Capability, cloud: CloudEntry): PublicState | null {
  if (!service.clouds?.includes(cloud.id)) return null;
  const state = weaker(renderedState(service), cloud.servicesState);
  return state === "deferred" ? null : state;
}

/** Public services that cover a cloud, with their state there. */
export function servicesOnCloud(cloud: CloudEntry): { service: Capability; state: PublicState }[] {
  return publicCapabilities(SERVICES).flatMap((service) => {
    const state = serviceStateOnCloud(service, cloud);
    return state ? [{ service, state }] : [];
  });
}

const CLOUD_WORDS: Record<CloudId, RegExp> = { aws: /\bAWS\b|\bEKS\b/, azure: /\bAzure\b|\bAKS\b/, gcp: /Google Cloud|\bGCP\b|\bGKE\b/ };

/**
 * Whether a summary written in the registry reads correctly on a cloud's page:
 * one that names other clouds but not this one ("your AWS or Azure
 * environment" on the Google Cloud page) is not shown there.
 */
export function summaryFitsCloud(text: string, cloud: CloudEntry): boolean {
  const named = (Object.keys(CLOUD_WORDS) as CloudId[]).filter((id) => CLOUD_WORDS[id].test(text));
  return named.length === 0 || named.includes(cloud.id);
}

/** Public services not tied to any cloud (e.g. application testing). */
export function cloudIndependentServices(): Capability[] {
  return publicCapabilities(SERVICES).filter((s) => !s.clouds);
}

/**
 * An ARIA capability's state on one cloud. Cloud-specific capabilities apply
 * only to their clouds. Cloud-agnostic ones (verification, records…) can
 * never be more ready on a cloud than ARIA's evaluation there.
 */
export function productStateOnCloud(cap: Capability, cloud: CloudEntry): PublicState | null {
  if (cap.visibility === "never") return null;
  if (cap.clouds) return cap.clouds.includes(cloud.id) ? renderedState(cap) : null;
  const evaluation = capabilityById(cloud.platformCapabilityId);
  if (!evaluation) return null;
  const state = weaker(renderedState(cap), renderedState(evaluation));
  return state === "deferred" ? null : state;
}

/** Public ARIA capabilities that apply to a cloud, with their state there. */
export function productOnCloud(cloud: CloudEntry): { capability: Capability; state: PublicState }[] {
  return publicCapabilities(PRODUCT_CAPABILITIES).flatMap((capability) => {
    const state = productStateOnCloud(capability, cloud);
    return state ? [{ capability, state }] : [];
  });
}

/** Per-cloud page copy. Everything here must hold whatever the states are. */
export interface CloudCopy {
  eyebrow: string;
  title: string;
  intro: string;
  /** One line for the /cloud overview card. */
  servicesLine: string;
  productLine: string;
  /** Access model, stated without claims the onboarding cannot back. */
  access: string[];
  /** What is being expanded (clouds still launching). */
  expansion?: string[];
}

export const CLOUD_COPY: Record<CloudId, CloudCopy> = {
  aws: {
    eyebrow: "Cloud · AWS",
    title: "AWS Cloud Security",
    intro:
      `Security engineering for AWS accounts: we assess your controls, fix what fails with your team and re-check the result, with ${PRODUCT_DISPLAY_NAME} assessing your AWS controls and keeping the evidence.`,
    servicesLine: "Assessment, remediation, retainers and engineering for AWS accounts.",
    productLine: "Control evaluation with findings (observed and expected values), evidence records, re-checks and export. Your team applies fixes.",
    access: [
      "Assessment uses a cross-account least-privilege role with ExternalId on the AWS account you choose.",
      "The software is not given write access and does not change your cloud.",
      "An authorised reviewer approves each proposed change.",
      "You can remove access at any time.",
    ],
  },
  azure: {
    eyebrow: "Cloud · Microsoft Azure",
    title: "Microsoft Azure Security",
    intro:
      `Security engineering for Azure subscriptions, delivered by our engineers: we assess your controls, fix what fails with your team and re-check the result. Hosted ${PRODUCT_DISPLAY_NAME} Azure scanning is currently paused pending staging credential validation.`,
    servicesLine: "Assessment, remediation, retainers and engineering for Azure subscriptions.",
    productLine: "Paused pending hosted credential validation. Services on Azure are delivered by our engineers.",
    access: [
      "Hosted software onboarding for Azure is paused until service-principal validation passes staging acceptance.",
      "For a services engagement, the access we need is agreed in writing for that engagement, starting from the narrowest read access the task needs.",
      "A named person in your organisation authorizes every change, and you can remove access at any time.",
    ],
  },
  gcp: {
    eyebrow: "Cloud · Google Cloud",
    title: "Google Cloud Security",
    intro:
      `Google Cloud is planned. ${PRODUCT_DISPLAY_NAME} does not support Google Cloud today, and we have not validated a Google Cloud offering.`,
    servicesLine: "Not yet offered. Talk to us if you need Google Cloud work.",
    productLine: "The software does not support Google Cloud.",
    access: [
      "The software does not connect to Google Cloud today.",
      "Any future access model will be validated on Google Cloud before a capability is offered.",
    ],
    expansion: [
      "Evaluation of the same control catalogue on Google Cloud projects",
      "Least-privilege onboarding with a service account",
      "Assessment, remediation and retainer services for Google Cloud",
    ],
  },
};

/** ARIA's common model on every cloud (maturity differs by cloud). */
export const ARIA_MODEL = [
  { step: "Evaluate", body: "Check each control on each resource from read-only access." },
  { step: "Fix", body: "Your engineers apply the change after a named person approves it; the software records it." },
  { step: "Verify", body: "Re-run the same check; only a passing check counts." },
  { step: "Keep secure", body: "Re-check on demand and flag drift. Scheduled re-checks are not yet available." },
  { step: "Evidence", body: "Signed, linked records and a closure record." },
];
