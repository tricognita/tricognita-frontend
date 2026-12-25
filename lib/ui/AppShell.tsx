"use client";

import { resetRetryGate } from "@/lib/api/retry-gate";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "./cn";
import { Sidebar } from "./Sidebar";
import { canDo, type Capability } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { navFor, PRODUCT_BASE } from "@/lib/product/navigation";
import { shellIdentity } from "@/lib/session-state";
import { productRoleOf, PRODUCT_ROLE_LABEL } from "@/lib/domain";

/**
 * AppShell — the product frame: sidebar, header, content.
 *
 * Responsive behaviour (FRONTEND_ARCHITECTURE.md §7):
 *   ≥1280  full sidebar (240px)
 *   1024–1279 icon rail (64px), labels on hover
 *   <1024  drawer opened from the header
 *
 * The shell holds no product data. It reads only the session, so a slow or
 * failing data call never blanks the navigation.
 */

export function AppShell({ children }: { children: React.ReactNode }) {
  const { role, email, isLoading, mfaEnabled, unavailable, isAuthenticated, retry, customRole } = useSession();
  const identity = shellIdentity({ role, isLoading, unavailable, isAuthenticated });
  const pathname = usePathname() ?? "";
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [signOutState, setSignOutState] = React.useState<"idle" | "working" | "failed">("idle");

  // Ends the session on the server (the token is revoked, not just forgotten), then leaves.
  // If the server cannot be reached the user is told so and stays signed in: pretending to
  // have signed out while the session is still valid would be the unsafe answer.
  async function signOut() {
    setSignOutState("working");
    try {
      const res = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      // A full navigation, not router.push: it discards every cached response (SWR) that
      // belonged to the user who just signed out.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    } catch {
      setSignOutState("failed");
    } finally {
      // RL-2: reset once the logout request has resolved (success or failure), never before it is attempted, so a
      // failed sign-out does not cancel reads of a session that is still valid until then.
      resetRetryGate();
    }
  }

  // Close the mobile drawer on navigation.
  React.useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  const can = React.useCallback((c: Capability) => canDo(role, c), [role]);
  const sections = navFor(role, customRole);
  const productRole = productRoleOf(role);

  return (
    <div className="min-h-screen bg-[var(--surface-canvas)] text-[var(--fg)]">
      <a
        href="#product-main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-[var(--z-toast)] focus:m-2 focus:rounded-[var(--radius-tight)] focus:bg-[var(--surface-raised)] focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <div className="flex">
        {/* Desktop sidebar */}
        <aside
          className={cn(
            "hidden lg:flex flex-col shrink-0 border-r border-[var(--border-subtle)] bg-[var(--surface-base)]",
            "sticky top-0 h-screen overflow-y-auto",
            "lg:w-16 xl:w-60",
          )}
        >
          <div className="px-3 py-4 border-b border-[var(--border-subtle)]">
            <Link
              href={`${PRODUCT_BASE}/overview`}
              className="block font-[var(--font-display)] text-[var(--text-sm)] tracking-[0.14em] uppercase text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] rounded-sm"
            >
              <span className="xl:hidden">T</span>
              <span className="hidden xl:inline">Tricognita</span>
            </Link>
          </div>
          {identity === "ready" ? (
            <>
              <div className="hidden xl:block">
                <Sidebar sections={sections} can={can} />
              </div>
              <div className="xl:hidden">
                <Sidebar sections={sections} can={can} collapsed />
              </div>
            </>
          ) : (
            <NavPending identity={identity} retry={retry} className="hidden xl:block" />
          )}
        </aside>

        <div className="flex-1 min-w-0 flex flex-col">
          <header className="sticky top-0 z-[var(--z-nav)] flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border-subtle)] bg-[var(--surface-base)]/95 backdrop-blur px-4 py-3">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation"
              aria-expanded={drawerOpen}
              className="lg:hidden rounded-[var(--radius-tight)] border border-[var(--border-default)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
            >
              Menu
            </button>
            <span className="lg:hidden font-[var(--font-display)] text-[var(--text-sm)] tracking-[0.14em] uppercase">
              Tricognita
            </span>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2 text-[11px] text-[var(--fg-subtle)]">
              {signOutState === "failed" && (
                <span role="alert" className="text-[var(--fg)]">
                  Could not sign you out. You are still signed in; try again.
                </span>
              )}
              {identity === "loading" && <span aria-live="polite">Checking your session…</span>}
              {identity === "unavailable" && (
                <span role="status" className="text-[var(--fg)]">
                  Could not confirm who you are.{" "}
                  <button type="button" onClick={retry} className="underline underline-offset-2">Try again</button>
                </span>
              )}
              {!isLoading && email && (
                <span className="hidden sm:inline max-w-[22ch] truncate" title={email}>
                  {email}
                </span>
              )}
              {!isLoading && productRole && <span>{PRODUCT_ROLE_LABEL[productRole]}</span>}
              {/* The user's OWN sign-in security, one click from every page. The status is shown only when the server
                  reported it (mfaEnabled is null while unknown); it is never guessed. */}
              {!isLoading && email && (
                <Link
                  href={`${PRODUCT_BASE}/account/security`}
                  aria-current={pathname === `${PRODUCT_BASE}/account/security` ? "page" : undefined}
                  className="rounded-[var(--radius-tight)] border border-[var(--border-default)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg-muted)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
                >
                  Account security
                  {mfaEnabled === false && <span className="ml-1.5 text-[var(--status-warning)]">· two-step off</span>}
                  {mfaEnabled === true && <span className="ml-1.5 text-[var(--status-success)]">· two-step on</span>}
                </Link>
              )}
              <a
                href="mailto:support@tricognita.com?subject=Tricognita%20Support%20Request"
                className="rounded-[var(--radius-tight)] border border-[var(--border-default)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg-muted)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
              >
                Support
              </a>
              <button
                type="button"
                onClick={() => void signOut()}
                disabled={signOutState === "working"}
                className="rounded-[var(--radius-tight)] border border-[var(--border-default)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg-muted)] hover:text-[var(--fg)] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
              >
                {signOutState === "working" ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </header>

          <main id="product-main" className="flex-1 px-4 py-6 md:px-6 lg:px-8">
            <div className="mx-auto w-full max-w-[var(--container-max)] flex flex-col gap-6">
              {children}
            </div>
          </main>
        </div>
      </div>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-[var(--z-overlay)] flex">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setDrawerOpen(false)}
            className="absolute inset-0 bg-[var(--surface-canvas)]/70 backdrop-blur-[2px] cursor-default"
          />
          <div className="relative h-full w-[280px] max-w-[85vw] overflow-y-auto border-r border-[var(--border-default)] bg-[var(--surface-base)]">
            <div className="flex items-center justify-between px-3 py-4 border-b border-[var(--border-subtle)]">
              <span className="font-[var(--font-display)] text-[var(--text-sm)] tracking-[0.14em] uppercase">
                Tricognita
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation"
                className="text-[var(--fg-muted)] hover:text-[var(--fg)] px-1 text-lg leading-none rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
              >
                ×
              </button>
            </div>
            {identity === "ready" ? (
              <Sidebar sections={sections} can={can} onNavigate={() => setDrawerOpen(false)} />
            ) : (
              <NavPending identity={identity} retry={retry} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shown instead of the navigation until the role is known. A role-less menu (only "Account security") would read as
 * the user's real menu; this says what is happening and offers a retry.
 */
function NavPending({ identity, retry, className }: { identity: "loading" | "unavailable" | "signed-out" | "ready"; retry: () => void; className?: string }) {
  return (
    <div className={cn("px-3 py-4 text-[var(--text-xs)] text-[var(--fg-muted)]", className)} role="status" aria-live="polite">
      {identity === "loading" && "Loading your navigation…"}
      {identity === "unavailable" && (
        <>
          <p>Your navigation could not be loaded because your session could not be confirmed. Retrying.</p>
          <button type="button" onClick={retry} className="mt-2 underline underline-offset-2 text-[var(--fg)]">Try again</button>
        </>
      )}
      {identity === "signed-out" && <a href="/login" className="underline underline-offset-2 text-[var(--fg)]">Sign in again</a>}
    </div>
  );
}
