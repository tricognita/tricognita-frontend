"use client";

import { useState } from "react";
import { Button, Card, HStack, Section, VStack } from "@/lib/ui";
import { mcpClientConfig } from "@/lib/api/api-keys";

/** Short read-only setup guide for connecting an MCP-compatible AI assistant. */
export function ConnectMcpSection({ apiBaseUrl }: { apiBaseUrl: string | null }) {
  const { endpoint, configJson } = mcpClientConfig(apiBaseUrl);
  const [copied, setCopied] = useState<"address" | "config" | "failed" | null>(null);

  async function copy(text: string, kind: "address" | "config") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Section
      eyebrow="Model Context Protocol"
      title="Connect an AI assistant"
      description="Use a key with the scan:read scope to connect an MCP client."
      spacing="sm"
    >
      <Card>
        <VStack gap="sm">
          <p className="text-[var(--text-sm)] text-[var(--fg)]">
            The assistant can only read.
          </p>
          {endpoint ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Address:</span>
              <code className="min-w-0 break-all text-[var(--text-xs)] text-[var(--fg)]">{endpoint}</code>
              <Button variant="secondary" size="sm" onClick={() => void copy(endpoint, "address")}>
                Copy address
              </Button>
            </div>
          ) : (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              The API host for this deployment is not configured, so no live address is shown. Replace{" "}
              <code className="text-[var(--fg)]">https://api.example.com</code> below with the host from your Tricognita engineer.
            </p>
          )}
          <div className="flex flex-col gap-2">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Example MCP client configuration (replace <code className="text-[var(--fg)]">YOUR_API_KEY</code> with your key):
            </p>
            <pre
              tabIndex={0}
              aria-label="Example MCP client configuration"
              className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
            >
              <code>{configJson}</code>
            </pre>
            <HStack className="flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void copy(configJson, "config")}>
                Copy configuration
              </Button>
              {copied === "address" && (
                <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Address copied.
                </span>
              )}
              {copied === "config" && (
                <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Configuration copied.
                </span>
              )}
              {copied === "failed" && (
                <span role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                  Your browser did not allow copying. Select the text above and copy it by hand.
                </span>
              )}
            </HStack>
          </div>
        </VStack>
      </Card>
    </Section>
  );
}
