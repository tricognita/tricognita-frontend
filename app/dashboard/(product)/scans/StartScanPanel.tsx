"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { Badge, Button, Card, HStack, Skeleton, VStack } from "@/lib/ui";
import { useCloudAccounts } from "@/lib/data";
import { AWS_NOT_IN_BETA, resolveScanCapabilityState, servicePlaceholderForProvider } from "@/lib/api/cloud-onboarding";
import { ApiError } from "@/lib/api/client";
import { canStartScan } from "@/lib/domain/status";
import {
  ENGINE_DISPLAY_NAME,
  PROVIDER_STATUS_LABEL,
  PROVIDER_STATUS_TEXT,
  apiProvider,
  fetchEngines,
  isScansNotEnabled,
  startScan,
  type ProviderStatus,
} from "@/lib/api/scans";
import { INPUT, LABEL, NotEnabledState } from "./ScanBits";

const PROVIDER_INTENT: Record<ProviderStatus, "success" | "info" | "warning"> = {
  available: "success",
  beta: "info",
  not_validated: "warning",
  unknown: "warning",
};

/** The stated product state when the API refuses AWS: AWS is switched off for the beta, not a permissions failure. */
export const AWS_SCANS_OFF =
  "The scan was not started. AWS scans are not available on this environment yet. Hosted Azure evaluation is currently paused.";

/**
 * Start an extended scan of one connected account. The provider comes from the account, never from a free choice, and
 * the engine's own status for that provider is shown as the API states it ("Not validated" until a real integration
 * test has passed). Only ADMIN and SECOPS see this panel; the edge and the API decide again.
 */
export function StartScanPanel({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const engines = useSWR("scan-engines", fetchEngines, { revalidateOnFocus: false, shouldRetryOnError: false });
  const accounts = useCloudAccounts();
  const [engineName, setEngineName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [servicesInput, setServicesInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  if (engines.error && isScansNotEnabled(engines.error)) return <NotEnabledState />;

  const list = engines.data ?? [];
  const engine = list.find((e) => e.engine === engineName) ?? list[0];
  const connected = (accounts.data ?? []).filter((a) => canStartScan(a.connection));
  const account = connected.find((a) => a.id === accountId);
  const providerInfo = account && engine ? engine.providers.find((p) => p.provider === apiProvider(account.provider)) : undefined;
  const canStart = !!engine && !!account && !!providerInfo && !busy;

  async function submit() {
    if (inFlight.current || !engine || !account || !providerInfo) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const services = servicesInput
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const { scanId } = await startScan({
        cloudAccountId: account.id,
        engine: list.length > 1 ? engine.engine : undefined, // one listed engine is no choice: the server decides
        provider: account.provider,
        services: services.length > 0 ? services : undefined,
      });
      router.push(`/dashboard/scans/${encodeURIComponent(scanId)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403 && e.code === AWS_NOT_IN_BETA) {
        setError(AWS_SCANS_OFF);
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      // An unreachable or failed API after every retry leaves the outcome unknown: say so, never "not started".
      const unknown = e instanceof ApiError && (e.status === 0 || e.status >= 500);
      setError(unknown ? `The result could not be confirmed; check the scan history before starting again. ${msg}` : `The scan was not started. ${msg}`);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <VStack gap="sm">
        <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Start extended scan</span>
        <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          Runs a read-only scan of one connected account. It does not change anything in your cloud.
        </p>
        {engines.isLoading || accounts.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : engines.error ? (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
            The scanning engines could not be loaded: {engines.error.message}
          </p>
        ) : list.length === 0 ? (
          <p className="text-[var(--text-xs)] text-[var(--fg)]">No scanning engine is available on this environment.</p>
        ) : (
          <>
            {list.length > 1 && (
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Engine</span>
                <select className={INPUT} value={engine?.engine ?? ""} onChange={(e) => setEngineName(e.target.value)}>
                  {list.map((e) => (
                    <option key={e.engine} value={e.engine}>
                      {ENGINE_DISPLAY_NAME} {e.version}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {engine && (
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                {ENGINE_DISPLAY_NAME} (pre-release): <span className="font-mono">{engine.version}</span>
              </span>
            )}
            <label className="flex flex-col gap-1">
              <span className={LABEL}>Cloud account</span>
              <select
                aria-label="Cloud account to scan"
                className={INPUT}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                <option value="">Choose a connected account</option>
                {connected.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.alias} ({a.provider} {a.accountIdMasked})
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className={LABEL}>Services filter (optional)</span>
              <input
                aria-label="Services filter"
                type="text"
                placeholder={servicePlaceholderForProvider(account?.provider)}
                className={INPUT}
                value={servicesInput}
                onChange={(e) => setServicesInput(e.target.value)}
              />
            </label>
            {account && engine && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Capability status:{" "}
                <span className="font-medium text-[var(--fg)]">
                  {resolveScanCapabilityState({
                    enginesUnavailable: !!engines.error,
                    providerStatus: providerInfo?.status,
                    accountConnection: account.connection,
                    providerSupportedByEngine: !!providerInfo,
                  })}
                </span>
              </p>
            )}
            {accounts.error && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                Your cloud accounts could not be loaded: {accounts.error.message}
              </p>
            )}
            {!accounts.error && connected.length === 0 && (
              <p className="text-[var(--text-xs)] text-[var(--fg)]">
                No connected account. Connect one under Cloud accounts first.
              </p>
            )}
            {(account?.connection === "PERMISSION_FAILURE" || account?.connection === "PERMISSION_PARTIAL") && (
              <p role="note" className="text-[var(--text-xs)] text-[var(--fg)]">
                This account is missing a permission for some controls. They will be reported as Not assessed, never
                Passing. {account.message}
              </p>
            )}
            {engine && (
              <VStack gap="xs">
                <span className={LABEL}>Provider status</span>
                {engine.providers.length === 0 ? (
                  <span className="text-[var(--text-xs)] text-[var(--fg)]">This engine reports no supported provider.</span>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {engine.providers.map((p) => (
                      <li key={p.provider} className="flex flex-wrap items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
                        <span className="font-mono uppercase">{p.provider}</span>
                        <Badge intent={PROVIDER_INTENT[p.status]} size="xs">
                          {PROVIDER_STATUS_LABEL[p.status]}
                        </Badge>
                        <span className="text-[var(--fg-muted)]">
                          {p.checks} checks. {PROVIDER_STATUS_TEXT[p.status]}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </VStack>
            )}
            {account && apiProvider(account.provider) === "aws" && (
              <p role="note" className="text-[var(--text-xs)] text-[var(--fg)]">
                AWS scans are only available if this environment has switched them on. The API decides when you start the scan; if
                it refuses, no scan is created.
              </p>
            )}
            {account && engine && !providerInfo && (
              <p role="note" className="text-[var(--text-xs)] text-[var(--fg)]">
                The scan engine does not scan {account.provider} accounts on this environment.
              </p>
            )}
          </>
        )}
        <HStack gap="sm">
          <Button size="sm" disabled={!canStart} onClick={() => void submit()}>
            {busy ? "Starting…" : "Start scan"}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
            Close
          </Button>
        </HStack>
        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
            {error}
          </p>
        )}
      </VStack>
    </Card>
  );
}
