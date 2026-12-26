"use client";

import { useState } from "react";
import useSWR from "swr";
import { Badge, Button, Card, DateTime, EmptyState, ErrorState, Section, Skeleton, VStack } from "@/lib/ui";
import { isAbortError } from "@/lib/api/client";
import { SESSIONS_PATH, endOtherSessions, endSession, fetchSessions, type ActiveSession } from "@/lib/api/sessions";

/** Where the reader is signed in, and ending those sessions. The device in use is ended by signing out. */
export function Sessions() {
  const list = useSWR<ActiveSession[], Error>(SESSIONS_PATH, fetchSessions, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const others = list.data?.filter((s) => !s.current) ?? [];

  async function run(key: string, end: () => Promise<unknown>, done: string) {
    setBusy(key);
    setStatus(null);
    try {
      await end();
      setStatus({ ok: true, text: done });
    } catch (e) {
      setStatus({ ok: false, text: `This may not have worked, so check the list. ${(e as Error).message}` });
    } finally {
      await list.mutate().catch(() => {});
      setBusy(null);
    }
  }

  return (
    <Section title="Where you are signed in" description="Your own sessions in this organisation. End any you do not recognise, then change your password.">
      <Card>
        <VStack gap="md">
          {status && (
            <p role={status.ok ? "status" : "alert"} className={status.ok ? "text-[var(--text-xs)] text-[var(--emerald-400)]" : "break-words text-[var(--text-xs)] text-[var(--rose-400)]"}>
              {status.text}
            </p>
          )}
          {list.error && !isAbortError(list.error) ? (
            <ErrorState
              title="We could not load your sessions"
              description="You may be signed in on devices that are not shown here."
              detail={list.error.message}
              action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
            />
          ) : !list.data ? (
            <VStack gap="sm" aria-busy="true" aria-label="Loading your sessions">
              {Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </VStack>
          ) : list.data.length === 0 ? (
            <EmptyState title="No sessions listed yet" description="A session appears here the next time it is renewed, within about 15 minutes." />
          ) : (
            <ul className="divide-y divide-[var(--border)]" aria-label="Your sessions">
              {list.data.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
                      {s.device}
                      {s.current && <Badge intent="success">This device</Badge>}
                    </p>
                    <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
                      {s.ip && <>Address {s.ip}. </>}
                      {s.signedInAt && <>Signed in <DateTime value={s.signedInAt} variant="relative" />. </>}
                      {s.lastActiveAt && <>Last renewed <DateTime value={s.lastActiveAt} variant="relative" />.</>}
                    </p>
                  </div>
                  {!s.current && (
                    <Button variant="secondary" size="sm" disabled={busy !== null} aria-label={`End the session on ${s.device}${s.ip ? `, address ${s.ip}` : ""}`}
                      onClick={() => void run(s.id, () => endSession(s.id), "That session has ended.")}>
                      {busy === s.id ? "Ending…" : "End session"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {list.data && list.data.length > 0 && !list.error && (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              A session in use is renewed about every 15 minutes. One that started before this list existed appears after its next renewal.
            </p>
          )}
          {others.length > 0 && !list.error && (
            <div>
              <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => void run("others", endOtherSessions, "Your other sessions have ended. You stay signed in here.")}>
                {busy === "others" ? "Ending…" : "End all other sessions"}
              </Button>
            </div>
          )}
        </VStack>
      </Card>
    </Section>
  );
}
