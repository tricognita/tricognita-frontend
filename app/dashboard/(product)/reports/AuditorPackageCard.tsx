"use client";

import * as React from "react";
import useSWR from "swr";
import { Button, Card, CardBody, CardHeader, HStack, VStack } from "@/lib/ui";
import {
  CUSTOM_FRAMEWORKS_PATH,
  fetchCustomFrameworks,
  type CustomFrameworkListItem,
} from "@/lib/api/custom-frameworks";
import {
  BUILTIN_FRAMEWORK_OPTIONS,
  downloadBlob,
  downloadEvidencePackage,
  evidencePackageErrorText,
} from "@/lib/api/evidence-package";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

const SELECT =
  "w-full sm:w-auto sm:min-w-[16rem] rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

/**
 * Auditor package card (API/compliance_evidence_package.go).
 * Shown only to roles with viewEvidence. Downloads a streamed ZIP archive from the BFF.
 */
export function AuditorPackageCard() {
  const { role } = useSession();
  const mayDownload = canDo(role, "viewEvidence");
  const mayListCustom = mayDownload && canDo(role, "viewControls");

  const customSwr = useSWR<CustomFrameworkListItem[], Error>(
    mayListCustom ? CUSTOM_FRAMEWORKS_PATH : null,
    fetchCustomFrameworks,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const [selected, setSelected] = React.useState(BUILTIN_FRAMEWORK_OPTIONS[0].id);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const selectId = React.useId();

  if (!mayDownload) return null;

  const customFrameworks = customSwr.data ?? [];

  async function handleDownload() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const pkg = await downloadEvidencePackage(selected);
      downloadBlob(pkg.blob, pkg.filename);
    } catch (e) {
      setError(evidencePackageErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card density="comfortable" className="border-[var(--border-default)] bg-[var(--surface-raised)]">
      <CardHeader
        eyebrow="Export"
        title="Auditor package"
        description="The ZIP holds manifest.json with SHA-256 digests, results.csv, findings.csv (masked accounts and opaque resource references), evidence.json, and README.txt explaining each status. Not assessed is not a pass."
      />
      <CardBody>
        <VStack gap="sm">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <label htmlFor={selectId} className="flex flex-col gap-1">
              <span className="text-[var(--text-xs)] font-medium text-[var(--fg-muted)]">Framework</span>
              <select
                id={selectId}
                className={SELECT}
                value={selected}
                disabled={busy}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setError(null);
                }}
              >
                <optgroup label="Built-in frameworks">
                  {BUILTIN_FRAMEWORK_OPTIONS.map((fw) => (
                    <option key={fw.id} value={fw.id}>
                      {fw.label}
                    </option>
                  ))}
                </optgroup>
                {customFrameworks.length > 0 && (
                  <optgroup label="Custom frameworks">
                    {customFrameworks.map((fw) => (
                      <option key={fw.id} value={fw.id}>
                        {fw.version ? `${fw.name} (${fw.version})` : fw.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>

            <HStack gap="xs" align="center">
              <Button size="md" variant="primary" loading={busy} disabled={busy || !selected} onClick={() => void handleDownload()}>
                Download ZIP
              </Button>
            </HStack>
          </div>

          {customSwr.error && (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Custom frameworks could not be loaded right now. Built-in frameworks can still be downloaded.
            </p>
          )}

          {error && (
            <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
              {error}
            </p>
          )}
        </VStack>
      </CardBody>
    </Card>
  );
}
