/**
 * lib/plans — declarative plan tier definitions.
 *
 * Phase 17 — revenue infrastructure. The platform already has plan
 * tiers in lib/rbac.ts for capability gating; this module is the
 * customer-facing source of truth for plan features, quotas, and
 * pricing structure.
 *
 * Design rules:
 *   - Plans are DATA, not code branches. Adding a tier or a quota
 *     dimension is a single object edit.
 *   - Quota numbers reflect honest current operational ceilings,
 *     not aspirational targets.
 *   - No payment processing. This is the entitlement scaffolding
 *     for Phase 18+ when Stripe wiring happens.
 *
 * Pricing is documented in docs/PRICING_MODEL.md and is intentionally
 * NOT hard-coded here — pricing changes as we learn from pilots.
 *
 * ── What is actually enforced (audit 2026-12-06) ───────────────────────────
 * - The API stores a plan per user/tenant and accepts exactly
 *   `free | starter | professional | enterprise` (api identityPlans,
 *   tenantPlans). It enforces NO plan quota and NO plan feature.
 * - The only plan enforcement is the frontend capability gate in lib/rbac.ts
 *   (MIN_PLAN): advanced operational views gate on `professional`, and
 *   policies / API keys / alert routes need `enterprise`.
 * - Quotas below are NOT enforced anywhere (PLAN_QUOTAS_ENFORCED). The only
 *   live limits are per-tenant concurrency caps in lib/tenant-quota.ts,
 *   identical for every plan.
 * - Features marked false are not verified on staging or are not offered.
 *   Do not flip one to true without staging evidence.
 * - The public marketing site publishes no plan tiers or prices.
 * - The Stripe webhook accepts `starter | professional | enterprise` (aligned with
 *   API_ACCEPTED_PLAN_IDS paid tiers); unknown plans fail closed and
 *   cancellations/payment failures downgrade back to `free`.
 */

/** Plan quotas are display targets only; nothing enforces them. */
export const PLAN_QUOTAS_ENFORCED = false;

/**
 * Plan ids the Go API accepts for users (identity_admin.go identityPlans).
 * lib/plans.test.ts fails if PLANS and this list drift apart.
 */
export const API_ACCEPTED_PLAN_IDS = ["free", "starter", "professional", "enterprise"] as const;

/**
 * Plan ids the Stripe webhook accepts (main.go validStripePlans).
 * Aligned with API_ACCEPTED_PLAN_IDS paid tiers; unrecognized metadata
 * fails closed (HTTP 422 on webhook; resolves to `free` here).
 */
export const STRIPE_WEBHOOK_PLAN_IDS = ["starter", "professional", "enterprise"] as const;

import type { Plan } from "./rbac";

export type { Plan };

export interface PlanQuotas {
  /** Maximum scans initiated per calendar month. Display target; NOT enforced (PLAN_QUOTAS_ENFORCED). */
  scans_per_month: number;
  /** Maximum exports generated per month. */
  exports_per_month: number;
  /** Active webhook subscriptions. */
  webhook_subscriptions: number;
  /** Maximum users on the tenant. */
  team_members: number;
  /** Maximum cloud accounts connected. */
  cloud_accounts: number;
  /** Whether usage-overage is allowed (soft cap) or hard. */
  overage_allowed: boolean;
}

export interface PlanFeatures {
  /** ARIA autonomous remediation (vs manual approval only). */
  autonomous_remediation: boolean;
  /** Bedrock/SageMaker AI features. */
  ai_remediation: boolean;
  /** Cross-account scanning (vs single account). */
  multi_account: boolean;
  /** Webhook integrations. */
  webhooks: boolean;
  /** Slack adapter. */
  slack_integration: boolean;
  /** SIEM NDJSON export. */
  siem_export: boolean;
  /** SOC 2 evidence pack export. */
  soc2_evidence_pack: boolean;
  /** Executive PDF reporting. */
  executive_reporting: boolean;
  /** Attack-graph (xyflow). */
  attack_graph: boolean;
  /** Zero-trust dashboards. */
  zero_trust: boolean;
  /** Policy management surfaces. */
  policy_management: boolean;
  /** Priority support tier. */
  priority_support: boolean;
  /** Customer-managed KMS keys. */
  customer_managed_kms: boolean;
}

export interface PlanDefinition {
  id: Plan;
  /** Customer-visible display name. */
  name: string;
  /** Customer-facing tagline. */
  tagline: string;
  /** Pricing model description — NOT a literal price. See PRICING_MODEL.md. */
  pricing_summary: string;
  quotas: PlanQuotas;
  features: PlanFeatures;
  /** Customer-visible "good fit for" guidance. */
  good_fit_for: string;
}

// ─── The catalog ────────────────────────────────────────────────────────────
//
// Adding a tier:
//   1. Append to PLANS below.
//   2. Update PLAN_RANK in lib/rbac.ts to keep capability gating consistent.
//   3. Document the change in docs/PRICING_MODEL.md.

export const PLANS: Record<Plan, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    tagline: "Try Tricognita on one cloud account.",
    pricing_summary: "$0 — evaluation tier.",
    good_fit_for:
      "Solo evaluators and security-curious developers. One account, basic posture visibility.",
    quotas: {
      scans_per_month: 10,
      exports_per_month: 5,
      webhook_subscriptions: 1,
      team_members: 3,
      cloud_accounts: 1,
      overage_allowed: false,
    },
    features: {
      autonomous_remediation: false,
      ai_remediation: false,
      multi_account: false,
      webhooks: true,
      slack_integration: true,
      siem_export: false,
      soc2_evidence_pack: false,
      executive_reporting: false,
      attack_graph: false,
      zero_trust: false,
      policy_management: false,
      priority_support: false,
      customer_managed_kms: false,
    },
  },
  starter: {
    id: "starter",
    name: "Starter",
    tagline: "Production posture for small teams.",
    pricing_summary: "Bespoke per-team pricing during pilot phase.",
    good_fit_for:
      "Small engineering and security teams monitoring AWS posture and exports during pilot onboarding. Remediation is applied by your team.",
    quotas: {
      scans_per_month: 200,
      exports_per_month: 50,
      webhook_subscriptions: 5,
      team_members: 15,
      cloud_accounts: 3,
      overage_allowed: true,
    },
    features: {
      autonomous_remediation: false,
      ai_remediation: false,
      multi_account: false,
      webhooks: true,
      slack_integration: true,
      siem_export: false,
      soc2_evidence_pack: false,
      executive_reporting: false,
      attack_graph: false,
      zero_trust: false,
      policy_management: false,
      priority_support: false,
      customer_managed_kms: false,
    },
  },
  professional: {
    id: "professional",
    name: "Professional",
    tagline: "Mature security operations for growing organizations.",
    pricing_summary: "Annual contract — pricing reflects deployment scale.",
    good_fit_for:
      "Growing multi-account teams onboarding production AWS environments with compliance mapping and guided remediation tracking. Terms are agreed per customer.",
    quotas: {
      scans_per_month: 1000,
      exports_per_month: 500,
      webhook_subscriptions: 20,
      team_members: 75,
      cloud_accounts: 15,
      overage_allowed: true,
    },
    features: {
      autonomous_remediation: false,
      ai_remediation: false,
      multi_account: false,
      webhooks: true,
      slack_integration: true,
      siem_export: false,
      soc2_evidence_pack: false,
      executive_reporting: false,
      attack_graph: false,
      zero_trust: true,
      policy_management: false,
      priority_support: false,
      customer_managed_kms: false,
    },
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    tagline: "Adds policy management, API keys and alert routing.",
    pricing_summary: "Enterprise agreement — multi-year, custom terms.",
    good_fit_for:
      "Organisations that need policy management, API keys and alert routing. Terms are agreed per customer.",
    quotas: {
      scans_per_month: 10_000,
      exports_per_month: 5_000,
      webhook_subscriptions: 100,
      team_members: 500,
      cloud_accounts: 100,
      overage_allowed: true,
    },
    features: {
      autonomous_remediation: false,
      ai_remediation: false,
      multi_account: false,
      webhooks: true,
      slack_integration: true,
      siem_export: false,
      soc2_evidence_pack: false,
      executive_reporting: false,
      attack_graph: false,
      zero_trust: true,
      policy_management: true,
      priority_support: false,
      customer_managed_kms: false,
    },
  },
};

export const PLAN_ORDER: Plan[] = ["free", "starter", "professional", "enterprise"];

/**
 * planFor — resolve a plan definition from a tier id. Falls back to
 * free so missing/unknown plan strings don't crash callers.
 */
export function planFor(id: Plan | string | undefined | null): PlanDefinition {
  if (!id || !(id in PLANS)) return PLANS.free;
  return PLANS[id as Plan];
}

/**
 * nextPlanFrom — returns the next plan in the upgrade ladder, or null
 * if already on the top tier.
 */
export function nextPlanFrom(current: Plan): PlanDefinition | null {
  const idx = PLAN_ORDER.indexOf(current);
  if (idx < 0 || idx >= PLAN_ORDER.length - 1) return null;
  return PLANS[PLAN_ORDER[idx + 1]];
}

export type QuotaKey = keyof PlanQuotas;
/** Quota dimensions that are numeric (used for usage bars). */
export const NUMERIC_QUOTA_KEYS: QuotaKey[] = [
  "scans_per_month",
  "exports_per_month",
  "webhook_subscriptions",
  "team_members",
  "cloud_accounts",
];

export type FeatureKey = keyof PlanFeatures;

/**
 * featureAvailable — typed accessor for "does this plan include feature X?".
 */
export function featureAvailable(plan: Plan, feature: FeatureKey): boolean {
  return PLANS[plan].features[feature];
}
