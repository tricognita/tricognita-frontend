"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AuthorizingState,
  Button,
  Card,
  HStack,
  NotAuthorizedState,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import { ApiError, apiSend } from "@/lib/api/client";
import { useControls, useOrganisation } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../QueryBoundary";
import { SsoSettingsSection } from "./SsoSettingsSection";
import { ScimSettingsSection } from "./ScimSettingsSection";
import { SlaPolicySection } from "./SlaPolicySection";
import { AiExplainSettingsSection } from "./AiExplainSettingsSection";

/**
 * Settings — organisation facts and the tenant-scoped MFA mandate.
 *
 * Plan/status come from /api/usage and require_mfa reads/writes through the
 * tenant-scoped /api/tenant/settings endpoint (/api/organizations remains
 * strictly platform-operator only).
 */

const QUOTA_LABELS: Record<string, string> = {
  team_members: "Team members",
  cloud_accounts: "Cloud accounts",
  scans_per_month: "Scans this month",
  exports_per_month: "Exports this month",
  webhook_subscriptions: "Webhook subscriptions",
};

function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">{label}</dt>
      <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{value}</dd>
      {note && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{note}</p>}
    </div>
  );
}

export function SettingsScreen({ apiBaseUrl }: { apiBaseUrl: string | null }) {
  const { role, mfaVerified, isLoading: sessionLoading } = useSession();
  const org = useOrganisation();
  const controls = useControls();
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  async function toggleRequireMfa(next: boolean) {
    setMfaBusy(true);
    setMfaError(null);
    try {
      await apiSend<{ require_mfa: boolean }>("POST", "/api/tenant/settings", "update MFA requirement", {
        require_mfa: next,
      });
      org.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "mfa_required") {
        setMfaError(
          "Changing the organisation MFA policy requires two-step verification on your current sign-in. Enrol or sign in with MFA under Account security first.",
        );
      } else {
        setMfaError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setMfaBusy(false);
    }
  }

  // The capability cannot be evaluated until the role is known, and the
  // protected surface must not render while the answer is outstanding.
  if (sessionLoading) return <AuthorizingState />;
  if (!canDo(role, "manageSettings")) {
    return <NotAuthorizedState subject="organisation settings" askWho="an administrator" />;
  }

  return (
    <VStack gap="lg">
      <Section
        eyebrow="Organisation"
        title="Your organisation"
        description="What Tricognita verifies for you."
        spacing="sm"
      >
        <QueryBoundary
          query={org}
          unavailableMessage="Your organisation's name and the size of the control baseline verified for it."
          skeleton={<Skeleton className="h-24 w-full" />}
        >
          {(data) => (
            <Card>
              <dl className="grid gap-4 sm:grid-cols-2">
                <Fact label="Organisation" value={data.name} />
                <Fact
                  label="Controls in baseline"
                  value={String(data.controlsInBaseline)}
                  note={
                    controls.data && controls.data.length !== data.controlsInBaseline
                      ? `${controls.data.length} currently loaded`
                      : undefined
                  }
                />
                {data.plan && (
                  <Fact
                    label="Plan"
                    value={data.plan}
                    note={
                      data.quotaEnforced === true
                        ? "Plan limits enforced"
                        : data.quotaEnforced === false
                          ? "Advisory plan limits"
                          : undefined
                    }
                  />
                )}
                {data.status && <Fact label="Account status" value={data.status} />}
                {(data.quotas ?? [])
                  .filter((q) => q.used !== null)
                  .map((q) => (
                    <Fact
                      key={q.key}
                      label={QUOTA_LABELS[q.key] ?? q.key}
                      value={`${q.used} / ${q.limit}`}
                    />
                  ))}
              </dl>
            </Card>
          )}
        </QueryBoundary>
      </Section>

      <Section
        eyebrow="Security policy"
        title="Settings you can change"
        description="Enforce two-step verification across all organisation members."
        spacing="sm"
      >
        <QueryBoundary
          query={org}
          unavailableMessage="Organisation policy settings."
          skeleton={<Skeleton className="h-20 w-full" />}
        >
          {(data) => (
            <Card>
              <VStack gap="sm">
                <HStack justify="between" align="center" gap="md" className="flex-wrap">
                  <VStack gap="xs">
                    <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">
                      Require two-step verification (MFA)
                    </span>
                    <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                      {data.requireMfa
                        ? "Enabled: every member must sign in with an enrolled authenticator."
                        : "Optional for non-privileged members (administrators and SecOps always require MFA)."}
                    </span>
                  </VStack>
                  <Button
                    size="sm"
                    variant={data.requireMfa ? "secondary" : "primary"}
                    disabled={mfaBusy}
                    onClick={() => void toggleRequireMfa(!data.requireMfa)}
                  >
                    {mfaBusy ? "Saving…" : data.requireMfa ? "Disable mandate" : "Require MFA"}
                  </Button>
                </HStack>
                {mfaError && (
                  <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                    {mfaError}
                  </p>
                )}
              </VStack>
            </Card>
          )}
        </QueryBoundary>
      </Section>

      <SlaPolicySection mfaVerified={mfaVerified} />

      <AiExplainSettingsSection isAdmin={role === "ADMIN"} mfaVerified={mfaVerified} />

      {/* The API refuses both without two-step verification, so they are not asked for. */}
      {role === "ADMIN" && !mfaVerified && (
        <Section eyebrow="Sign-in" title="Single sign-on and user provisioning" spacing="sm">
          <Card>
            <p className="text-[var(--text-sm)] text-[var(--fg)]">
              Managing these needs a sign-in with two-step verification. If you have none, set it up under Account security, then sign in again.
            </p>
          </Card>
        </Section>
      )}
      {role === "ADMIN" && mfaVerified && <SsoSettingsSection />}
      {role === "ADMIN" && mfaVerified && <ScimSettingsSection apiBaseUrl={apiBaseUrl} />}

      <Section
        eyebrow="Support & plan"
        title="Plan changes, renewal & support"
        description="Subscription adjustments, billing renewals, and account offboarding are handled directly with your Tricognita account team."
        spacing="sm"
      >
        <Card>
          <VStack gap="xs">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              To upgrade your plan, adjust quotas, request a pre-offboarding data export, or cancel your subscription, email{" "}
              <a
                href="mailto:support@tricognita.com?subject=Tricognita%20Account%20and%20Plan%20Request"
                className="underline underline-offset-2 text-[var(--fg)]"
              >
                support@tricognita.com
              </a>
              .
            </p>
          </VStack>
        </Card>
      </Section>

      <nav aria-label="Related surfaces">
        <HStack gap="lg" className="flex-wrap">
          <Link
            href="/dashboard/controls"
            className="text-[var(--text-xs)] underline underline-offset-2 text-[var(--fg-muted)] hover:text-[var(--fg)] rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            Controls — the baseline itself
          </Link>
          <Link
            href="/dashboard/cloud-accounts"
            className="text-[var(--text-xs)] underline underline-offset-2 text-[var(--fg-muted)] hover:text-[var(--fg)] rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            Cloud accounts — what it is verified against
          </Link>
        </HStack>
      </nav>
    </VStack>
  );
}
