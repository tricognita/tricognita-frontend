import { GO_API } from "@/lib/jit-secret";
import { authedRoute, logRoute } from "@/lib/bff-log";
import { findByEmail } from "@/lib/users";
import { planFor, NUMERIC_QUOTA_KEYS, PLAN_QUOTAS_ENFORCED, type QuotaKey } from "@/lib/plans";
import {
  tenantUsage,
  tenantUsageHistory,
} from "@/lib/usage-accounting";
import { deriveLifecycle } from "@/lib/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/usage
 *
 * Tenant-scoped current-period usage + plan + quota status +
 * derived lifecycle stage. Any authenticated role.
 *
 * Drives /dashboard/plan customer-visible plan & usage page.
 *
 * Returns:
 *   {
 *     plan: PlanDefinition,
 *     period: "yyyy-mm",
 *     usage: { dimension -> count },
 *     active_users: number,
 *     quotas: [{ key, limit, used, pct, overage_allowed }, ...],
 *     lifecycle: LifecycleAssessment,
 *     history: TenantUsageSummary[] (last 6 months)
 *   }
 */

// Map usage dimensions onto quota dimensions. Many quotas don't have
// a counterpart counter today (team_members, cloud_accounts come from
// Postgres-backed inventories — Phase 18+). Returning -1 here signals
// "no usage data yet" to the consumer rather than fake-zeroing.
const QUOTA_TO_USAGE: Record<QuotaKey, string | null> = {
  scans_per_month: "scans",
  exports_per_month: "exports",
  webhook_subscriptions: null, // count of subscriptions, not counter
  team_members: null,
  cloud_accounts: null,
  overage_allowed: null,
};

export const GET = authedRoute(async ({ ctx, session, token }) => {
  let refused = false;
  const fetchUpstreamUsage = async (): Promise<{
    plan?: string;
    status?: string;
    enforced?: boolean;
    unlimited?: boolean;
    usage?: { team_members?: { used?: number; limit?: number }; cloud_accounts?: { used?: number; limit?: number }; scans_this_month?: number };
  } | null> => {
    try {
      const res = await fetch(`${GO_API}/api/usage`, {
        headers: { Authorization: `Bearer ${token}`, "X-Request-ID": ctx.requestId },
        signal: AbortSignal.timeout(5000),
      });
      refused = res.status === 403;
      if (!res.ok) return null;
      return (await res.json()) as {
        plan?: string;
        status?: string;
        enforced?: boolean;
        usage?: { team_members?: { used?: number; limit?: number }; cloud_accounts?: { used?: number; limit?: number }; scans_this_month?: number };
      };
    } catch {
      return null;
    }
  };

  const [user, current, history, upstreamUsage] = await Promise.all([
    findByEmail(session.email),
    tenantUsage(session.tenantId),
    tenantUsageHistory(session.tenantId, 6),
    fetchUpstreamUsage(),
  ]);

  const planId = upstreamUsage?.plan ?? user?.plan ?? "free";
  const plan = planFor(planId);
  const lifecycle = deriveLifecycle(history);

  const liveUsed: Record<string, number | null> = {
    team_members: typeof upstreamUsage?.usage?.team_members?.used === "number" ? upstreamUsage.usage.team_members.used : null,
    cloud_accounts: typeof upstreamUsage?.usage?.cloud_accounts?.used === "number" ? upstreamUsage.usage.cloud_accounts.used : null,
    scans_per_month:
      typeof upstreamUsage?.usage?.scans_this_month === "number" && Number.isFinite(upstreamUsage.usage.scans_this_month)
        ? upstreamUsage.usage.scans_this_month
        : null,
  };
  const liveLimits: Record<string, number | null> = {
    team_members:
      typeof upstreamUsage?.usage?.team_members?.limit === "number" && upstreamUsage.usage.team_members.limit > 0
        ? upstreamUsage.usage.team_members.limit
        : null,
    cloud_accounts:
      typeof upstreamUsage?.usage?.cloud_accounts?.limit === "number" && upstreamUsage.usage.cloud_accounts.limit > 0
        ? upstreamUsage.usage.cloud_accounts.limit
        : null,
  };
  const enforced = upstreamUsage?.enforced ?? PLAN_QUOTAS_ENFORCED;

  // Build quota status rows from Redis counters + live Postgres counts when available.
  const quotas = NUMERIC_QUOTA_KEYS.map((key) => {
    const usageKey = QUOTA_TO_USAGE[key];
    const limit = liveLimits[key] ?? (plan.quotas[key] as number);
    const used =
      liveUsed[key] !== undefined && liveUsed[key] !== null
        ? liveUsed[key]
        : usageKey && usageKey in current.counters
          ? (current.counters as Record<string, number>)[usageKey]
          : null;
    const pct = used !== null && limit > 0 ? Math.min(100, (used / limit) * 100) : null;
    return {
      key,
      limit,
      used,
      pct,
      overage_allowed: enforced ? false : plan.quotas.overage_allowed,
    };
  });

  logRoute(ctx, "info", "usage.tenant.read", {
    plan: planId,
    period: current.period,
    lifecycle: lifecycle.stage,
  });

  return Response.json({
    plan,
    status: typeof upstreamUsage?.status === "string" ? upstreamUsage.status : undefined,
    enforced,
    period: current.period,
    usage: current.counters,
    active_users: current.active_users,
    quotas,
    lifecycle,
    history,
    // Exactly what the Go API knows about the organisation, or null: the fields above fill gaps from the plan catalogue.
    live: upstreamUsage,
    live_refused: refused,
  });
});
