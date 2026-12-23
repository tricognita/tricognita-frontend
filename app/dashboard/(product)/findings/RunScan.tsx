"use client";

import * as React from "react";
import { Button, HStack } from "@/lib/ui";
import { startScan } from "@/lib/api/scans";
import { ApiError } from "@/lib/api/client";
import { canStartScan } from "@/lib/domain/status";
import type { CloudAccount } from "@/lib/domain";
import { roleMayCallApi } from "@/lib/api-authz";
import { useSession } from "@/lib/use-session";

/** "Run scan" for one connected AWS account. Shown only to the roles that may start one; the server chooses the engine. */
export function RunScan({ accounts, onQueued }: { accounts: CloudAccount[]; onQueued?: () => void }) {
  const { role } = useSession();
  const aws = accounts.filter((a) => a.provider === "AWS" && canStartScan(a.connection));
  const [account, setAccount] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const inFlight = React.useRef(false);
  if (!role || !roleMayCallApi(role, "/api/scans", "POST") || aws.length === 0) return null;
  const chosen = aws.some((a) => a.id === account) ? account : aws[0].id;

  async function go() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { status } = await startScan({ cloudAccountId: chosen, provider: "AWS" });
      setMessage(`Scan queued (${status}). Findings update when it completes.`);
      onQueued?.();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      // An unreachable or failed API leaves the outcome unknown: say so, never "not started".
      const unknown = e instanceof ApiError && (e.status === 0 || e.status >= 500);
      setMessage(unknown ? `The result could not be confirmed; check the scan history before starting again. ${why}` : `The scan was not started. ${why}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <HStack gap="sm" align="center" className="flex-wrap">
      <label className="sr-only" htmlFor="run-scan-account">
        Account to scan
      </label>
      <select
        id="run-scan-account"
        value={chosen}
        onChange={(e) => setAccount(e.target.value)}
        className="rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]"
      >
        {aws.map((a) => (
          <option key={a.id} value={a.id}>
            {a.alias} · {a.accountIdMasked}
          </option>
        ))}
      </select>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => void go()}>
        Run scan
      </Button>
      <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        {message}
      </span>
    </HStack>
  );
}
