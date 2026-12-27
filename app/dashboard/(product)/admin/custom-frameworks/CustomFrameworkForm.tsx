"use client";

import * as React from "react";
import { Badge, Button, Card, CardBody, CardHeader, HStack, VStack } from "@/lib/ui";
import { useControls } from "@/lib/data";
import type { Control } from "@/lib/domain";
import {
  CF_DESC_MAX,
  CF_MAX_CONTROLS_PER_REQ,
  CF_NAME_MAX,
  CF_REQ_ID_MAX,
  CF_REQ_TITLE_MAX,
  CF_VERSION_MAX,
  parseCustomFrameworkJson,
  validateCustomFrameworkInput,
  type CustomFrameworkInput,
} from "@/lib/api/custom-frameworks";

const FIELD =
  "w-full rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL = "text-[var(--text-xs)] font-medium text-[var(--fg-muted)]";
const MAX_MATCHES = 25;

interface CustomFrameworkFormProps {
  mode: "create" | "edit";
  initial: CustomFrameworkInput;
  busy: boolean;
  onSubmit: (input: CustomFrameworkInput) => Promise<boolean>;
  onCancel: () => void;
}

export function emptyFrameworkInput(): CustomFrameworkInput {
  return {
    name: "",
    version: "",
    description: "",
    sections: [
      {
        title: "",
        description: "",
        requirements: [{ id: "", title: "", description: "", control_ids: [] }],
      },
    ],
  };
}

export function CustomFrameworkForm({ mode, initial, busy, onSubmit, onCancel }: CustomFrameworkFormProps) {
  const controlsQuery = useControls();
  const catalogue = React.useMemo(() => controlsQuery.data ?? [], [controlsQuery.data]);
  const knownControlIds = React.useMemo(
    () => (controlsQuery.data ? new Set(controlsQuery.data.map((c) => c.id)) : undefined),
    [controlsQuery.data],
  );
  const controlNameById = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const c of catalogue) m.set(c.id, c.name);
    return m;
  }, [catalogue]);

  const [draft, setDraft] = React.useState<CustomFrameworkInput>(initial);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [jsonText, setJsonText] = React.useState("");
  const [jsonError, setJsonError] = React.useState<string | null>(null);
  const [jsonNotice, setJsonNotice] = React.useState<string | null>(null);
  const [searchByKey, setSearchByKey] = React.useState<Record<string, string>>({});
  const formId = React.useId();

  React.useEffect(() => {
    setDraft(initial);
    setFormError(null);
    setJsonError(null);
    setJsonNotice(null);
    setSearchByKey({});
  }, [initial]);

  function loadJson() {
    setJsonError(null);
    setJsonNotice(null);
    const parsed = parseCustomFrameworkJson(jsonText, knownControlIds);
    if (!parsed.ok) {
      setJsonError(parsed.error);
      return;
    }
    setDraft(parsed.value);
    setFormError(null);
    setJsonNotice("JSON loaded into the form. Review it below and save when ready.");
  }

  function fillJsonFromForm() {
    setJsonText(JSON.stringify(draft, null, 2));
    setJsonError(null);
    setJsonNotice("Current form copied to JSON.");
  }

  function updateSection(si: number, patch: Partial<CustomFrameworkInput["sections"][number]>) {
    setDraft((cur) => ({
      ...cur,
      sections: cur.sections.map((s, idx) => (idx === si ? { ...s, ...patch } : s)),
    }));
  }

  function removeSection(si: number) {
    setDraft((cur) => ({ ...cur, sections: cur.sections.filter((_, idx) => idx !== si) }));
  }

  function addSection() {
    setDraft((cur) => ({
      ...cur,
      sections: [...cur.sections, { title: "", description: "", requirements: [] }],
    }));
  }

  function updateRequirement(
    si: number,
    ri: number,
    patch: Partial<CustomFrameworkInput["sections"][number]["requirements"][number]>,
  ) {
    setDraft((cur) => ({
      ...cur,
      sections: cur.sections.map((s, sIdx) =>
        sIdx !== si
          ? s
          : {
              ...s,
              requirements: s.requirements.map((r, rIdx) => (rIdx === ri ? { ...r, ...patch } : r)),
            },
      ),
    }));
  }

  function addRequirement(si: number) {
    setDraft((cur) => ({
      ...cur,
      sections: cur.sections.map((s, idx) =>
        idx !== si
          ? s
          : {
              ...s,
              requirements: [...s.requirements, { id: "", title: "", description: "", control_ids: [] }],
            },
      ),
    }));
  }

  function removeRequirement(si: number, ri: number) {
    setDraft((cur) => ({
      ...cur,
      sections: cur.sections.map((s, sIdx) =>
        sIdx !== si ? s : { ...s, requirements: s.requirements.filter((_, rIdx) => rIdx !== ri) },
      ),
    }));
  }

  function toggleControl(si: number, ri: number, controlId: string) {
    const current = draft.sections[si].requirements[ri].control_ids;
    if (current.includes(controlId)) {
      updateRequirement(si, ri, { control_ids: current.filter((id) => id !== controlId) });
      return;
    }
    if (current.length >= CF_MAX_CONTROLS_PER_REQ) return;
    updateRequirement(si, ri, { control_ids: [...current, controlId] });
  }

  function matchingControls(query: string, selected: string[]): { items: Control[]; total: number } {
    const needle = query.trim().toLowerCase();
    const sel = new Set(selected);
    const filtered = catalogue.filter((c) => {
      if (sel.has(c.id)) return false;
      if (!needle) return true;
      return (
        c.id.toLowerCase().includes(needle) ||
        c.name.toLowerCase().includes(needle) ||
        c.domain.toLowerCase().includes(needle)
      );
    });
    return { items: filtered.slice(0, MAX_MATCHES), total: filtered.length };
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const check = validateCustomFrameworkInput(draft, knownControlIds);
    if (!check.ok) {
      setFormError(check.error);
      return;
    }
    await onSubmit(check.value);
  }

  return (
    <Card density="comfortable" className="border-[var(--border-default)] bg-[var(--surface-raised)]">
      <CardHeader
        eyebrow={mode === "create" ? "New framework" : "Edit framework"}
        title={mode === "create" ? "Create custom framework" : `Edit ${initial.name || "framework"}`}
        description="Add sections, requirements, and linked controls from the catalogue. You can also paste JSON in the API shape to fill the form."
      />
      <CardBody>
        <VStack gap="md">
          <section aria-label="Fill from JSON" className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3">
            <VStack gap="sm">
              <label htmlFor={`${formId}-json`} className={LABEL}>
                Paste framework JSON (checked before filling the form)
              </label>
              <textarea
                id={`${formId}-json`}
                rows={5}
                value={jsonText}
                disabled={busy}
                onChange={(e) => setJsonText(e.target.value)}
                placeholder='{"name":"Example baseline","version":"1.0","description":"","sections":[{"title":"Access","description":"","requirements":[{"id":"ACC-1","title":"Require MFA","description":"","control_ids":["TC-IAM-01"]}]}]}'
                spellCheck={false}
                className={`${FIELD} font-mono text-[var(--text-xs)]`}
              />
              <HStack gap="xs" className="flex-wrap">
                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={loadJson}>
                  Load JSON into form
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={fillJsonFromForm}>
                  Copy form to JSON
                </Button>
              </HStack>
              {jsonError && (
                <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
                  {jsonError}
                </p>
              )}
              {jsonNotice && (
                <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  {jsonNotice}
                </p>
              )}
            </VStack>
          </section>

          <form onSubmit={(e) => void handleSubmit(e)} noValidate>
            <VStack gap="md">
              <div className="grid gap-3 sm:grid-cols-2">
                <label htmlFor={`${formId}-name`} className="flex flex-col gap-1">
                  <span className={LABEL}>Name (required)</span>
                  <input
                    id={`${formId}-name`}
                    className={FIELD}
                    value={draft.name}
                    maxLength={CF_NAME_MAX}
                    required
                    disabled={busy}
                    placeholder="Internal cloud baseline"
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label htmlFor={`${formId}-version`} className="flex flex-col gap-1">
                  <span className={LABEL}>Version</span>
                  <input
                    id={`${formId}-version`}
                    className={FIELD}
                    value={draft.version}
                    maxLength={CF_VERSION_MAX}
                    disabled={busy}
                    placeholder="2026.1"
                    onChange={(e) => setDraft({ ...draft, version: e.target.value })}
                  />
                </label>
              </div>

              <label htmlFor={`${formId}-desc`} className="flex flex-col gap-1">
                <span className={LABEL}>Description</span>
                <textarea
                  id={`${formId}-desc`}
                  className={FIELD}
                  rows={2}
                  value={draft.description}
                  maxLength={CF_DESC_MAX}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </label>

              <VStack gap="sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-[var(--text-sm)] font-semibold text-[var(--fg)]">
                    Sections ({draft.sections.length})
                  </h4>
                  <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={addSection}>
                    Add section
                  </Button>
                </div>

                {draft.sections.length === 0 && (
                  <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                    No sections yet. Add a section to hold requirements.
                  </p>
                )}

                {draft.sections.map((sec, si) => (
                  <div
                    key={si}
                    className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3"
                  >
                    <VStack gap="sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--fg-subtle)]">
                          Section {si + 1}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Remove section ${si + 1}`}
                          onClick={() => removeSection(si)}
                        >
                          Remove section
                        </Button>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label htmlFor={`${formId}-s-${si}-title`} className="flex flex-col gap-1">
                          <span className={LABEL}>Section title (required)</span>
                          <input
                            id={`${formId}-s-${si}-title`}
                            className={FIELD}
                            value={sec.title}
                            maxLength={CF_NAME_MAX}
                            required
                            disabled={busy}
                            onChange={(e) => updateSection(si, { title: e.target.value })}
                          />
                        </label>
                        <label htmlFor={`${formId}-s-${si}-desc`} className="flex flex-col gap-1">
                          <span className={LABEL}>Section description</span>
                          <input
                            id={`${formId}-s-${si}-desc`}
                            className={FIELD}
                            value={sec.description}
                            maxLength={CF_DESC_MAX}
                            disabled={busy}
                            onChange={(e) => updateSection(si, { description: e.target.value })}
                          />
                        </label>
                      </div>

                      <VStack gap="sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[var(--text-xs)] font-medium text-[var(--fg)]">
                            Requirements ({sec.requirements.length})
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="secondary"
                            disabled={busy}
                            onClick={() => addRequirement(si)}
                          >
                            Add requirement
                          </Button>
                        </div>

                        {sec.requirements.map((req, ri) => {
                          const key = `${si}-${ri}`;
                          const query = searchByKey[key] ?? "";
                          const matches = matchingControls(query, req.control_ids);
                          const atCap = req.control_ids.length >= CF_MAX_CONTROLS_PER_REQ;
                          return (
                            <div
                              key={ri}
                              className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3"
                            >
                              <VStack gap="sm">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[var(--text-xs)] font-medium text-[var(--fg-muted)]">
                                    Requirement {ri + 1}
                                  </span>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={`Remove requirement ${ri + 1} from section ${si + 1}`}
                                    onClick={() => removeRequirement(si, ri)}
                                  >
                                    Remove
                                  </Button>
                                </div>

                                <div className="grid gap-3 sm:grid-cols-2">
                                  <label htmlFor={`${formId}-r-${key}-id`} className="flex flex-col gap-1">
                                    <span className={LABEL}>Requirement ID (required)</span>
                                    <input
                                      id={`${formId}-r-${key}-id`}
                                      className={`${FIELD} font-mono`}
                                      value={req.id}
                                      maxLength={CF_REQ_ID_MAX}
                                      required
                                      disabled={busy}
                                      placeholder="IAM-1"
                                      onChange={(e) => updateRequirement(si, ri, { id: e.target.value })}
                                    />
                                  </label>
                                  <label htmlFor={`${formId}-r-${key}-title`} className="flex flex-col gap-1">
                                    <span className={LABEL}>Requirement title (required)</span>
                                    <input
                                      id={`${formId}-r-${key}-title`}
                                      className={FIELD}
                                      value={req.title}
                                      maxLength={CF_REQ_TITLE_MAX}
                                      required
                                      disabled={busy}
                                      onChange={(e) => updateRequirement(si, ri, { title: e.target.value })}
                                    />
                                  </label>
                                </div>

                                <label htmlFor={`${formId}-r-${key}-desc`} className="flex flex-col gap-1">
                                  <span className={LABEL}>Requirement description</span>
                                  <textarea
                                    id={`${formId}-r-${key}-desc`}
                                    className={FIELD}
                                    rows={2}
                                    value={req.description}
                                    maxLength={CF_DESC_MAX}
                                    disabled={busy}
                                    onChange={(e) => updateRequirement(si, ri, { description: e.target.value })}
                                  />
                                </label>

                                <VStack gap="xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label htmlFor={`${formId}-r-${key}-search`} className={LABEL}>
                                      Linked controls ({req.control_ids.length} / {CF_MAX_CONTROLS_PER_REQ})
                                    </label>
                                    {atCap && (
                                      <Badge size="xs" intent="warning">
                                        Limit reached
                                      </Badge>
                                    )}
                                  </div>

                                  {req.control_ids.length > 0 && (
                                    <ul className="flex flex-wrap gap-1.5" aria-label={`Selected controls for requirement ${ri + 1}`}>
                                      {req.control_ids.map((cid) => (
                                        <li
                                          key={cid}
                                          className="inline-flex max-w-full items-center gap-1 rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-base)] px-2 py-1 text-[var(--text-xs)] text-[var(--fg)]"
                                        >
                                          <span className="truncate font-mono">{cid}</span>
                                          {controlNameById.get(cid) && (
                                            <span className="hidden truncate text-[var(--fg-muted)] sm:inline">
                                              · {controlNameById.get(cid)}
                                            </span>
                                          )}
                                          <button
                                            type="button"
                                            disabled={busy}
                                            aria-label={`Remove control ${cid}`}
                                            className="rounded px-1 text-[var(--fg-muted)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
                                            onClick={() => toggleControl(si, ri, cid)}
                                          >
                                            ×
                                          </button>
                                        </li>
                                      ))}
                                    </ul>
                                  )}

                                  <input
                                    id={`${formId}-r-${key}-search`}
                                    type="search"
                                    className={FIELD}
                                    value={query}
                                    disabled={busy || controlsQuery.isLoading || Boolean(controlsQuery.error) || controlsQuery.unavailable}
                                    placeholder="Search controls by ID, name, or domain"
                                    onChange={(e) => setSearchByKey((prev) => ({ ...prev, [key]: e.target.value }))}
                                  />

                                  {controlsQuery.isLoading ? (
                                    <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Loading control catalogue…</p>
                                  ) : controlsQuery.unavailable ? (
                                    <p role="alert" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                                      The control catalogue is not available right now.
                                    </p>
                                  ) : controlsQuery.error ? (
                                    <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)]">
                                      The control catalogue could not be loaded. Reload to pick controls.
                                    </p>
                                  ) : matches.items.length === 0 ? (
                                    <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                                      No matching controls left to add.
                                    </p>
                                  ) : (
                                    <div className="max-h-44 overflow-y-auto rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-1">
                                      <ul className="space-y-1">
                                        {matches.items.map((ctl) => (
                                          <li key={ctl.id}>
                                            <button
                                              type="button"
                                              disabled={busy || atCap}
                                              onClick={() => toggleControl(si, ri, ctl.id)}
                                              className="flex w-full items-start justify-between gap-2 rounded px-2 py-1.5 text-left text-[var(--text-xs)] text-[var(--fg)] hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] disabled:opacity-50"
                                            >
                                              <span className="min-w-0 flex-1 break-words">
                                                <span className="font-mono font-medium">{ctl.id}</span>{" "}
                                                <span className="text-[var(--fg-muted)]">{ctl.name}</span>
                                              </span>
                                              <span className="shrink-0 text-[var(--fg-subtle)]">Add</span>
                                            </button>
                                          </li>
                                        ))}
                                      </ul>
                                      {matches.total > matches.items.length && (
                                        <p className="px-2 py-1 text-[10px] text-[var(--fg-subtle)]">
                                          Showing {matches.items.length} of {matches.total} matches. Narrow your search to see more.
                                        </p>
                                      )}
                                    </div>
                                  )}
                                </VStack>
                              </VStack>
                            </div>
                          );
                        })}
                      </VStack>
                    </VStack>
                  </div>
                ))}
              </VStack>

              {formError && (
                <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
                  {formError}
                </p>
              )}

              <HStack gap="xs" className="flex-wrap">
                <Button type="submit" size="sm" variant="primary" loading={busy} disabled={busy}>
                  {mode === "create" ? "Create framework" : "Save changes"}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
                  Cancel
                </Button>
              </HStack>
            </VStack>
          </form>
        </VStack>
      </CardBody>
    </Card>
  );
}
