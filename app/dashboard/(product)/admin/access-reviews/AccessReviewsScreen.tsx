"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, ConfirmDangerous, DateTime, Section, Skeleton, VStack } from "@/lib/ui";
import { apiGet, apiSend } from "@/lib/api/client";
import {
  MFA_LABEL, STATE_LABEL, parseReview, parseReviews, reviewError,
  type Review, type ReviewEntry, type ReviewSummary,
} from "@/lib/api/access-reviews";

const INPUT =
  "rounded border border-[var(--border,var(--sage-soft))] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const TEXT = "text-[var(--text-sm)] text-[var(--fg)]";
const WHAT = "access reviews";

/** One answer from the API: loading (data null), failed, or loaded. */
function useLoad<T>(path: string | null, parse: (body: unknown) => T) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    apiGet<unknown>(path, WHAT, { signal: abort.signal })
      .then((body) => setState({ path, data: parse(body), error: null }))
      .catch((e) => { if (!abort.signal.aborted) setState({ path, data: null, error: reviewError(e) }); });
    return () => abort.abort();
  }, [path, parse, reload]);
  const current = state && state.path === path ? state : null; // never another review's rows
  return { data: current?.data ?? null, error: current?.error ?? null, refresh: () => setReload((n) => n + 1) }; // the old answer stays until the new one
}

function Failed({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="space-y-2">
      <p role="alert" className={TEXT}>{message}</p>
      <Button size="sm" variant="secondary" onClick={retry}>Try again</Button>
    </div>
  );
}

function Entry({ e, open, busy, onDecide }: { e: ReviewEntry; open: boolean; busy: boolean; onDecide: (d: "keep" | "remove") => void }) {
  const undecided = e.state === "pending" || e.state === "overdue";
  return (
    <li className="space-y-2 rounded border border-[var(--border,var(--sage-soft))] p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={`break-words font-medium ${TEXT}`}>{e.name || e.email}{e.own && " (you)"}</p>
          <p className={`break-all ${HINT}`}>{e.email}</p>
        </div>
        <Badge intent={e.state === "keep" ? "success" : "neutral"} size="xs">{STATE_LABEL[e.state]}</Badge>
      </div>
      <p className={HINT}>
        Role {e.role || "unknown"} · {MFA_LABEL[e.mfa]} · Last sign-in: {e.lastSignIn ? <DateTime value={e.lastSignIn} /> : "unknown"}
      </p>
      <p className={`break-words ${HINT}`}>
        API keys they created:{" "}
        {e.apiKeys === null ? "unknown" : e.apiKeys.length === 0 ? "none" : e.apiKeys.map((k) => `${k.name} (${k.prefix})`).join(", ")}
      </p>
      {!undecided && e.decidedBy && <p className={`break-all ${HINT}`}>Decided by {e.decidedBy}</p>}
      {open && undecided && (e.own ? (
        <p className={HINT}>Another administrator must decide your own access.</p>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onDecide("keep")} aria-label={`Keep access for ${e.email}`}>Keep</Button>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => onDecide("remove")} aria-label={`Remove access for ${e.email}`}>Remove</Button>
        </div>
      ))}
    </li>
  );
}

/** Access reviews: a dated list of who has access, with a keep or remove decision for each. Administrators only. */
export function AccessReviewsScreen() {
  const reviews = useLoad<ReviewSummary[]>("/api/access-reviews", parseReviews);
  const [selected, setSelected] = useState<string | null>(null);
  const review = useLoad<Review>(selected ? `/api/access-reviews/${encodeURIComponent(selected)}` : null, parseReview);
  const [due, setDue] = useState("");
  const [removing, setRemoving] = useState<ReviewEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(run: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await run();
    } catch (e) {
      setError(reviewError(e));
    } finally {
      setBusy(false);
      setRemoving(null);
      review.refresh();
      reviews.refresh();
    }
  }

  function openReview(ev: React.FormEvent) {
    ev.preventDefault();
    if (!due) {
      setNotice(null);
      setError("Choose a due date.");
      return;
    }
    void change(async () => {
      const created = parseReview(await apiSend("POST", "/api/access-reviews", WHAT, { due_date: due }));
      setSelected(created.id);
      setNotice("Review opened.");
    });
  }

  const decide = (r: Review, e: ReviewEntry, decision: "keep" | "remove") =>
    change(async () => {
      await apiSend("PUT", `/api/access-reviews/${encodeURIComponent(r.id)}/entries/${encodeURIComponent(e.userId)}`, WHAT, { decision });
      setNotice(decision === "keep" ? `Access kept for ${e.email}.` : `Access removed for ${e.email}.`);
    });

  const complete = (r: Review) =>
    change(async () => {
      await apiSend("POST", `/api/access-reviews/${encodeURIComponent(r.id)}/complete`, WHAT);
      setNotice("Review completed.");
    });

  const r = review.data;
  const keys = removing?.apiKeys;

  return (
    <Section
      eyebrow="Access"
      title="Access reviews"
      description="Check who still needs access, and keep a record of each decision."
      spacing="sm"
    >
      <VStack gap="sm">
        <div aria-live="polite">
          {error && <p role="alert" className={TEXT}>{error}</p>}
          {notice && <p className={HINT}>{notice}</p>}
        </div>

        <Card>
          <VStack gap="sm">
            <form onSubmit={openReview} noValidate className="flex flex-wrap items-end gap-2">
              <label className={`flex flex-col gap-1 ${TEXT}`}>
                Due date of a new review
                <input type="date" className={INPUT} value={due} onChange={(ev) => setDue(ev.target.value)} />
              </label>
              <Button size="sm" type="submit" disabled={busy}>Open review</Button>
            </form>
            {reviews.error ? <Failed message={reviews.error} retry={reviews.refresh} />
              : !reviews.data ? <Skeleton className="h-16 w-full" />
              : reviews.data.length === 0 ? <p className={HINT}>No access reviews yet.</p>
              : (
                <ul className="space-y-2">
                  {reviews.data.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
                      <p className={TEXT}>
                        Opened <DateTime value={s.asOf} />, due {s.dueDate}.{" "}
                        {s.completedAt ? "Completed." : `${s.undecided} of ${s.total} not decided${s.overdue ? ", overdue" : ""}.`}
                      </p>
                      <Button size="sm" variant="secondary" onClick={() => { setSelected(s.id); setError(null); setNotice(null); }} aria-current={s.id === selected}>
                        View
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
          </VStack>
        </Card>

        {selected && (
          <Card>
            {review.error ? <Failed message={review.error} retry={review.refresh} />
              : !r ? <Skeleton className="h-32 w-full" />
              : (
                <VStack gap="sm">
                  <p className={TEXT}>
                    Access as of <DateTime value={r.asOf} />. Opened by {r.openedBy}. Due {r.dueDate}.
                    {r.overdue && " This review is overdue."}
                  </p>
                  {r.keysWithoutCreator > 0 && (
                    <p className={HINT}>Active API keys with no recorded creator: {r.keysWithoutCreator}. Check them under API keys.</p>
                  )}
                  {r.completedAt ? (
                    <p className={TEXT}>
                      Completed <DateTime value={r.completedAt} />.{" "}
                      <a className="underline" href={`/api/access-reviews/${encodeURIComponent(r.id)}/export`} download>Download CSV</a>
                    </p>
                  ) : (
                    <div>
                      <Button size="sm" disabled={busy || r.undecided > 0} onClick={() => void complete(r)}>Complete review</Button>
                      {r.undecided > 0 && <p className={`mt-1 ${HINT}`}>{r.undecided} of {r.total} still need a decision.</p>}
                    </div>
                  )}
                  <ul className="space-y-2">
                    {r.entries.map((e) => (
                      <Entry key={e.userId} e={e} open={!r.completedAt} busy={busy}
                        onDecide={(d) => (d === "remove" ? setRemoving(e) : void decide(r, e, d))} />
                    ))}
                  </ul>
                </VStack>
              )}
          </Card>
        )}
      </VStack>
      <ConfirmDangerous
        open={removing !== null && r !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => (removing && r ? decide(r, removing, "remove") : undefined)}
        title="Remove this person's access?"
        description={`${removing?.email ?? ""} is disabled and signed out.${
          keys === null ? " Check API keys they created: they are not revoked here." : keys && keys.length > 0 ? ` The API keys they created (${keys.length}) stay active: revoke them under API keys.` : ""
        }`}
        confirmPhrase="REMOVE"
        confirmLabel="Remove access"
        loading={busy}
      />
    </Section>
  );
}
