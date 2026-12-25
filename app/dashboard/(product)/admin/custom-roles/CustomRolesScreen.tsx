"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { Badge, Button, Card, ConfirmDangerous, Section, Skeleton, VStack } from "@/lib/ui";
import {
  assignCustomRole, createCustomRole, customRoleError, editCustomRole, fetchCustomRoles, retireCustomRole,
  type CustomRole, type CustomRolePerson, type CustomRoleState,
} from "@/lib/api/custom-roles";
import { CUSTOM_ROLE_CAPABILITIES } from "@/lib/custom-roles";

const INPUT =
  "w-full rounded border border-[var(--border,var(--sage-soft))] bg-[var(--bg)] px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const TEXT = "text-[var(--text-sm)] text-[var(--fg)]";
const ITEM = "space-y-2 rounded border border-[var(--border,var(--sage-soft))] p-3";

const BASE_ROLES = [...new Set(CUSTOM_ROLE_CAPABILITIES.flatMap((c) => c.base_roles))];
const available = (baseRole: string) => CUSTOM_ROLE_CAPABILITIES.filter((c) => c.base_roles.includes(baseRole));
const label = (id: string) => CUSTOM_ROLE_CAPABILITIES.find((c) => c.id === id)?.label ?? id;

const EMPTY = { id: null as string | null, name: "", baseRole: "VIEWER", capabilities: [] as string[] };

/** One person and the custom role they hold. Nothing changes until Save, so moving through the list is safe. */
function Person({ p, roles, busy, onSave }: { p: CustomRolePerson; roles: CustomRole[]; busy: boolean; onSave: (roleId: string | null) => void }) {
  const current = p.customRoleId ?? "";
  const [choice, setChoice] = useState(current);
  const options = roles.filter((r) => r.baseRole === p.role);
  const listed = current === "" || options.some((r) => r.id === current);
  return (
    <li className={ITEM}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={`break-words font-medium ${TEXT}`}>{p.name || p.email}</p>
          <p className={`break-all ${HINT}`}>{p.email} · {p.role}</p>
        </div>
        {p.blocked && <Badge intent="warning" size="xs">Blocked</Badge>}
      </div>
      {p.blocked && <p className={TEXT}>Their custom role does not fit their built-in role any more, so they cannot use the product. Choose again.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${INPUT} sm:!w-auto`} value={choice} disabled={busy} onChange={(ev) => setChoice(ev.target.value)} aria-label={`Custom role for ${p.email}`}>
          <option value="">None: everything {p.role} can do</option>
          {!listed && <option value={current} disabled>{p.customRoleName || "Unknown role"}</option>}
          {options.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <Button size="sm" variant="secondary" disabled={busy || choice === current} onClick={() => onSave(choice || null)} aria-label={`Save the custom role for ${p.email}`}>
          Save
        </Button>
      </div>
    </li>
  );
}

/** Custom roles: part of a built-in role, given to chosen people. Administrators only. */
export function CustomRolesScreen() {
  const state = useSWR("/api/custom-roles", fetchCustomRoles, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [form, setForm] = useState(EMPTY);
  const [retiring, setRetiring] = useState<CustomRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);

  async function change(run: () => Promise<CustomRoleState>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await state.mutate(await run(), { revalidate: false });
      setNotice(done);
      return true;
    } catch (e) {
      setError(customRoleError(e));
      return false;
    } finally {
      setBusy(false);
      setRetiring(null);
    }
  }

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    const { id, name } = form;
    const ok = await change(() => (id ? editCustomRole(id, form) : createCustomRole(form)), id ? `${name} saved. It applies from now on.` : `${name} created.`);
    if (ok) setForm(EMPTY);
  }

  const toggle = (id: string) =>
    setForm((f) => ({ ...f, capabilities: f.capabilities.includes(id) ? f.capabilities.filter((c) => c !== id) : [...f.capabilities, id] }));

  if (state.error || !state.data) {
    return (
      <Section eyebrow="Access" title="Custom roles" spacing="sm">
        {state.error ? (
          <div className="space-y-2">
            <p role="alert" className={TEXT}>{customRoleError(state.error)}</p>
            <Button size="sm" variant="secondary" onClick={() => void state.mutate()}>Try again</Button>
          </div>
        ) : <Skeleton className="h-32 w-full" />}
      </Section>
    );
  }
  const { roles, people } = state.data;

  return (
    <Section
      eyebrow="Access"
      title="Custom roles"
      description="Give someone only part of a built-in role. A custom role never adds rights."
      spacing="sm"
    >
      <VStack gap="sm">
        <div aria-live="polite">
          {error && <p role="alert" className={TEXT}>{error}</p>}
          {notice && <p className={HINT}>{notice}</p>}
        </div>

        <Card>
          <form onSubmit={(ev) => void save(ev)} className="space-y-3">
            <h3 className={`font-medium ${TEXT}`}>{form.id ? "Edit role" : "New role"}</h3>
            <label className={`flex flex-col gap-1 ${TEXT}`}>
              Name
              <input ref={nameInput} className={INPUT} value={form.name} minLength={2} maxLength={60} required autoComplete="off"
                onChange={(ev) => setForm({ ...form, name: ev.target.value })} />
            </label>
            <label className={`flex flex-col gap-1 ${TEXT}`}>
              Built-in role it is part of
              <select className={INPUT} value={form.baseRole} disabled={form.id !== null}
                onChange={(ev) => {
                  const baseRole = ev.target.value;
                  setForm({ ...form, baseRole, capabilities: form.capabilities.filter((id) => available(baseRole).some((c) => c.id === id)) });
                }}>
                {BASE_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <fieldset className="space-y-1">
              <legend className={TEXT}>What it can do</legend>
              {available(form.baseRole).map((c) => (
                <label key={c.id} className={`flex items-center gap-2 py-1 ${TEXT}`}>
                  <input type="checkbox" checked={form.capabilities.includes(c.id)} onChange={() => toggle(c.id)} />
                  {c.label}
                </label>
              ))}
            </fieldset>
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={busy || form.capabilities.length === 0}>{form.id ? "Save changes" : "Create role"}</Button>
              {form.id && <Button size="sm" type="button" variant="secondary" onClick={() => setForm(EMPTY)}>Cancel</Button>}
            </div>
          </form>
        </Card>

        <Card>
          <h3 className={`mb-2 font-medium ${TEXT}`}>Roles</h3>
          {roles.length === 0 ? <p className={HINT}>No custom roles yet.</p> : (
            <ul className="space-y-2">
              {roles.map((r) => (
                <li key={r.id} className={ITEM}>
                  <p className={`break-words font-medium ${TEXT}`}>{r.name}</p>
                  <p className={HINT}>Part of {r.baseRole} · {r.holders === 1 ? "1 person" : `${r.holders} people`}</p>
                  <p className={HINT}>{r.capabilities.map(label).join(" · ")}</p>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} aria-label={`Edit ${r.name}`}
                      onClick={() => { setForm({ id: r.id, name: r.name, baseRole: r.baseRole, capabilities: r.capabilities }); nameInput.current?.focus(); }}>
                      Edit
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy || r.holders > 0} onClick={() => setRetiring(r)} aria-label={`Retire ${r.name}`}>Retire</Button>
                  </div>
                  {r.holders > 0 && <p className={HINT}>To retire it, first change the role of the people who have it.</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h3 className={`font-medium ${TEXT}`}>People</h3>
          <p className={`mb-2 ${HINT}`}>
            Administrators always have every right and are not listed. If someone&apos;s built-in role changes, they are blocked until you choose again here.
          </p>
          {people.length === 0 ? <p className={HINT}>There is nobody to give a custom role to yet.</p> : (
            <ul className="space-y-2">
              {people.map((p) => (
                <Person key={`${p.userId}:${p.role}:${p.customRoleId}`} p={p} roles={roles} busy={busy}
                  onSave={(roleId) => void change(() => assignCustomRole(p.userId, roleId), `Role saved for ${p.email}. It applies from now on.`)} />
              ))}
            </ul>
          )}
        </Card>
      </VStack>
      <ConfirmDangerous
        open={retiring !== null}
        onClose={() => setRetiring(null)}
        onConfirm={async () => { if (retiring) await change(() => retireCustomRole(retiring.id), `${retiring.name} retired.`); }}
        title="Retire this role?"
        description={`${retiring?.name ?? ""} can no longer be given to anyone. This cannot be undone.`}
        confirmPhrase="RETIRE"
        confirmLabel="Retire role"
        loading={busy}
      />
    </Section>
  );
}
