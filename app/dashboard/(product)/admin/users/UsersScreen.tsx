"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  Card,
  ConfirmDangerous,
  DateTime,
  EmptyState,
  ErrorState,
  HStack,
  NotAuthorizedState,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import {
  changeUserRole,
  fetchUsers,
  inviteUser,
  removeUser,
  resetSsoLink,
  resetUserMfa,
  setTemporaryPassword,
  setUserStatus,
  type UserRow,
} from "@/lib/api/admin";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/**
 * Users: who can sign in to this organisation and what each may do.
 *
 * An administrator only ever sees and manages users of their own organisation; the
 * server enforces that, this page just shows what it is given. A new user has no
 * password until an administrator sets a temporary one here. It is generated in the
 * browser, shown once, and the user must replace it at first sign-in.
 */

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";
const ROLES = [
  "ADMIN",
  "SECOPS",
  "SOC_LEAD",
  "DEVSECOPS",
  "CLOUD_ENGINEER",
  "AUDITOR",
  "VIEWER",
] as const;
const ROLE_HELP: Record<string, string> = {
  ADMIN: "Everything in this organisation, including users and cloud accounts",
  SECOPS: "Run verifications, review findings, and approve remediations",
  SOC_LEAD: "Lead security triage, verify findings, and review audit evidence",
  DEVSECOPS: "Run verifications, inspect findings, and apply remediation fixes",
  CLOUD_ENGINEER: "Inspect cloud posture, remediate resources, and verify fixes",
  AUDITOR: "Read-only, including the audit trail and compliance evidence",
  VIEWER: "Read-only",
  CLIENT: "Legacy read-only workspace access",
};

function tempPassword(): string {
  const bytes = new Uint8Array(15);
  crypto.getRandomValues(bytes);
  return "Tc!" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function UserCard({ user, selfEmail, role, onChanged }: { user: UserRow; selfEmail: string; role: Parameters<typeof canDo>[0]; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmingMfa, setConfirmingMfa] = useState(false);
  const [confirmingSso, setConfirmingSso] = useState(false);
  const self = user.email.toLowerCase() === selfEmail.toLowerCase();

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      setMsg({ ok: true, text: text || `${label} done.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <Card>
      <VStack gap="sm">
        <HStack gap="sm" justify="between" align="start" className="flex-wrap">
          <VStack gap="xs" className="min-w-0">
            <span className="text-[var(--text-sm)] font-medium text-[var(--fg)] break-words">
              {user.name}
              {self && <span className="ml-2 text-[var(--text-xs)] text-[var(--fg-muted)]">(you)</span>}
            </span>
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)] break-all">{user.email}</span>
          </VStack>
          <HStack gap="xs" className="flex-wrap">
            <Badge intent={user.status === "active" ? "success" : "neutral"} size="xs">
              {user.status === "invite" ? "Invited" : user.status === "deactivated" ? "Disabled" : "Active"}
            </Badge>
            <Badge intent={user.mfaEnabled ? "success" : "neutral"} size="xs">
              {user.mfaEnabled ? "MFA on" : "MFA off"}
            </Badge>
          </HStack>
        </HStack>
        <p className="text-[var(--text-xs)] text-[var(--fg)]">
          {user.lastLoginAt ? (
            <>
              Last signed in <DateTime value={user.lastLoginAt} variant="both" />
            </>
          ) : (
            "Has not signed in"
          )}
          {user.mustReset ? " · must set a new password at next sign-in" : ""}
        </p>
        <HStack gap="sm" align="center" className="flex-wrap">
          <label className="flex items-center gap-2">
            <span className={LABEL}>Role</span>
            <select
              className={INPUT + " !w-auto"}
              value={user.role}
              disabled={busy || self}
              onChange={(e) => {
                const next = e.target.value; // read before awaiting: a controlled select reverts until the list refreshes
                void run("Role change", async () => {
                  await changeUserRole(user.id, next);
                  return `Role is now ${next}.`;
                });
              }}
            >
              {Array.from(new Set([user.role, ...ROLES])).map((r) => (
                <option key={r} value={r}>
                  {r}{ROLE_HELP[r] ? ` — ${ROLE_HELP[r]}` : ""}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void run("Temporary password", async () => {
                const pw = tempPassword();
                await setTemporaryPassword(user.id, pw);
                setShown(pw);
                return "Temporary password set. It is shown once below.";
              })
            }
          >
            Set temporary password
          </Button>
          {!self && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(user.status === "deactivated" ? "Enable" : "Disable", async () => {
                  const next = user.status === "deactivated" ? "active" : "deactivated";
                  await setUserStatus(user.id, next);
                  return next === "active" ? "User enabled." : "User disabled; they can no longer sign in.";
                })
              }
            >
              {user.status === "deactivated" ? "Enable" : "Disable"}
            </Button>
          )}
          {!self && user.mfaEnabled && canDo(role, "resetUserMfa") && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmingMfa(true)}>
              Reset MFA
            </Button>
          )}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmingSso(true)}>
            Reset SSO link
          </Button>
          {!self && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
              Deactivate
            </Button>
          )}
        </HStack>
        {shown && (
          <div role="status" className="rounded-[var(--radius)] border border-[var(--border)] p-2 text-[var(--text-xs)]">
            Temporary password (shown once, give it to {user.name} through a private channel):{" "}
            <code className="font-mono break-all select-all">{shown}</code>{" "}
            <Button size="sm" variant="ghost" onClick={() => setShown(null)}>
              I have copied it
            </Button>
          </div>
        )}
        {msg && (
          <p role={msg.ok ? "status" : "alert"} className="text-[var(--text-xs)] text-[var(--fg)] break-words">
            {msg.text}
          </p>
        )}
        <ConfirmDangerous
          open={confirmingMfa}
          onClose={() => setConfirmingMfa(false)}
          title={`Reset MFA for ${user.name}`}
          description={`This removes ${user.email}'s authenticator and signs them out everywhere. Their old authenticator entry stops working; they set up two-step sign-in again from Account security (administrators, and anyone in an organisation that requires it, must do so before using anything else). Until then they sign in with their password alone. Only do this after confirming their identity out of band. You cannot reset your own this way. The action is recorded in the audit trail under your name.`}
          confirmPhrase={user.email}
          confirmLabel="Remove authenticator"
          onConfirm={async () => {
            setConfirmingMfa(false);
            await run("MFA reset", async () => {
              const r = await resetUserMfa(user.id, user.email);
              return r.auditRecorded ? "Authenticator removed." : "Authenticator removed. The tenant audit mirror failed; the identity audit record is still written.";
            });
          }}
        />
        <ConfirmDangerous
          open={confirmingSso}
          onClose={() => setConfirmingSso(false)}
          title={`Reset SSO link for ${user.name}`}
          description={`This forgets which identity provider account belongs to ${user.email}. Their next single sign-on links the account again. Only do this after confirming the reason with them.`}
          confirmPhrase="RESET"
          confirmLabel="Reset link"
          onConfirm={async () => {
            setConfirmingSso(false);
            await run("SSO link reset", async () => { await resetSsoLink(user.id); return "Single sign-on link reset."; });
          }}
        />
        <ConfirmDangerous
          open={confirming}
          onClose={() => setConfirming(false)}
          title={`Deactivate ${user.name}`}
          description="Deactivates this user immediately and voids active sessions. Audit history is preserved; deactivated accounts cannot sign back in."
          confirmPhrase="DEACTIVATE"
          confirmLabel="Deactivate user"
          onConfirm={async () => {
            setConfirming(false);
            await run("Deactivate", async () => { await removeUser(user.id); return "User deactivated."; });
          }}
        />
      </VStack>
    </Card>
  );
}

function InviteUser({ onInvited }: { onInvited: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<string>("VIEWER");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && name.trim().length >= 2;

  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await inviteUser({ email: email.trim(), name: name.trim(), role });
      const inv = res.invitation;
      setLink(inv?.link ?? null);
      if (inv?.status === "sent") {
        const isSetupLink = Boolean(inv.link && inv.link.includes("/setup-password"));
        setMsg({
          ok: true,
          text: isSetupLink
            ? "User created and activation link email sent (/setup-password). They can choose their own password from the email link."
            : "User created and the invitation email was sent. Set a temporary password on their card so they can sign in, or have a platform admin send a one-time setup link.",
        });
      } else {
        // Never imply an email went out when it did not: say so, give the reason, and offer the next step clearly.
        const why: Record<string, string> = {
          app_base_url_missing: "the sign-in address for this environment is not configured",
          app_base_url_invalid: "the sign-in address for this environment is invalid",
          email_not_configured: "email delivery is not configured for this environment",
          email_send_failed: "the email provider refused or did not answer",
        };
        setMsg({
          ok: false,
          text: `User created, but the invitation email was NOT delivered (${why[inv?.reason ?? ""] ?? "delivery status unavailable"}). Set a temporary password on their card${inv?.link ? " and share the link below" : ""}, or ask a platform administrator to mint a one-time setup link.`,
        });
      }
      setEmail("");
      setName("");
      onInvited();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <VStack gap="sm">
        <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Invite a user</span>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Name</span>
          <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Email</span>
          <input className={INPUT} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Role</span>
          <select className={INPUT} value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}: {ROLE_HELP[r]}
              </option>
            ))}
          </select>
        </label>
        <HStack>
          <Button size="sm" disabled={busy || !valid} onClick={() => void submit()}>
            {busy ? "Creating…" : "Create user"}
          </Button>
        </HStack>
        {msg && (
          <p role={msg.ok ? "status" : "alert"} className="text-[var(--text-xs)] text-[var(--fg)] break-words">
            {msg.text}
          </p>
        )}
        {link && (
          <HStack>
            <code className="text-[var(--text-xs)] break-all text-[var(--fg)]">{link}</code>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => setCopied(false));
              }}
            >
              {copied ? "Copied" : "Copy link"}
            </Button>
          </HStack>
        )}
      </VStack>
    </Card>
  );
}

export function UsersScreen() {
  const { role, email, isLoading: sessionLoading } = useSession();
  const users = useSWR("admin:users", fetchUsers, { revalidateOnFocus: false, shouldRetryOnError: false });

  if (sessionLoading) return <AuthorizingState />;
  if (!canDo(role, "manageUsers")) {
    return <NotAuthorizedState subject="users and their roles" askWho="an administrator" />;
  }

  return (
    <VStack gap="lg">
      <Section
        eyebrow="Access"
        title="Users"
        description="Everyone who can sign in to your organisation, and what each of them may do."
        spacing="sm"
      >
        <VStack gap="sm">
          {users.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : users.error ? (
            <ErrorState
              title="We could not load your users"
              description="The request did not complete. Nothing was changed."
              detail={users.error instanceof Error ? users.error.message : String(users.error)}
              action={
                <Button variant="secondary" size="sm" onClick={() => void users.mutate()}>
                  Try again
                </Button>
              }
            />
          ) : (users.data ?? []).length === 0 ? (
            <EmptyState variant="bordered" title="No users yet" description="Invite the first person below." />
          ) : (
            <ul className="flex flex-col gap-2">
              {(users.data ?? []).map((u) => (
                <li key={u.id}>
                  <UserCard user={u} selfEmail={email ?? ""} role={role} onChanged={() => void users.mutate()} />
                </li>
              ))}
            </ul>
          )}
          <InviteUser onInvited={() => void users.mutate()} />
        </VStack>
      </Section>
    </VStack>
  );
}
