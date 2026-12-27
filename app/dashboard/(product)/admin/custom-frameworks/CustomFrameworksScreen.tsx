"use client";

import * as React from "react";
import useSWR from "swr";
import {
  AuthorizingState,
  Button,
  Card,
  ConfirmDangerous,
  DataTable,
  EmptyState,
  ErrorState,
  HStack,
  NotAuthorizedState,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import { isNotImplemented, type Query } from "@/lib/data";
import {
  CUSTOM_FRAMEWORKS_PATH,
  createCustomFramework,
  customFrameworkErrorText,
  deleteCustomFramework,
  fetchCustomFramework,
  fetchCustomFrameworks,
  toCustomFrameworkInput,
  updateCustomFramework,
  type CustomFrameworkDetail as CustomFrameworkDetailData,
  type CustomFrameworkInput,
  type CustomFrameworkListItem,
} from "@/lib/api/custom-frameworks";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../QueryBoundary";
import { CustomFrameworkDetail } from "./CustomFrameworkDetail";
import { CustomFrameworkForm, emptyFrameworkInput } from "./CustomFrameworkForm";

const DESCRIPTION =
  "Create your own compliance frameworks and map requirements to Tricognita controls. Not assessed is never counted as passing.";

export function CustomFrameworksScreen() {
  const { role, mfaVerified, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewControls")) {
    return <NotAuthorizedState subject="custom frameworks" askWho="an administrator" />;
  }
  const isAdmin = role === "ADMIN";
  return <CustomFrameworksBody isAdmin={isAdmin} mayChange={isAdmin && mfaVerified} />;
}

function CustomFrameworksBody({ isAdmin, mayChange }: { isAdmin: boolean; mayChange: boolean }) {
  const listSwr = useSWR<CustomFrameworkListItem[], Error>(CUSTOM_FRAMEWORKS_PATH, fetchCustomFrameworks, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const listQuery: Query<CustomFrameworkListItem[]> = {
    data: listSwr.data,
    isLoading: listSwr.isLoading,
    error: listSwr.error && !isNotImplemented(listSwr.error) && !isAbortError(listSwr.error) ? listSwr.error : undefined,
    unavailable: isNotImplemented(listSwr.error),
    refresh: () => void listSwr.mutate(),
  };

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [formState, setFormState] = React.useState<{
    mode: "create" | "edit";
    id?: string;
    initial: CustomFrameworkInput;
  } | null>(null);
  const [deleting, setDeleting] = React.useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<{ text: string; failed: boolean } | null>(null);

  const detailSwr = useSWR<CustomFrameworkDetailData, Error>(
    selectedId ? `${CUSTOM_FRAMEWORKS_PATH}/${selectedId}` : null,
    () => fetchCustomFramework(selectedId!),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  async function save(input: CustomFrameworkInput): Promise<boolean> {
    if (!formState || busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      const saved =
        formState.mode === "create"
          ? await createCustomFramework(input)
          : await updateCustomFramework(formState.id!, input);
      setSelectedId(saved.id);
      setFormState(null);
      await listSwr.mutate();
      await detailSwr.mutate(saved, { revalidate: false });
      setNotice({
        text: formState.mode === "create" ? `${saved.name} created.` : `${saved.name} saved.`,
        failed: false,
      });
      return true;
    } catch (e) {
      setNotice({ text: customFrameworkErrorText(e), failed: true });
      await listSwr.mutate().catch(() => undefined);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await deleteCustomFramework(deleting.id);
      const removedName = deleting.name;
      if (selectedId === deleting.id) setSelectedId(null);
      if (formState?.id === deleting.id) setFormState(null);
      setDeleting(null);
      await listSwr.mutate();
      setNotice({ text: `${removedName} deleted.`, failed: false });
    } catch (e) {
      setNotice({ text: customFrameworkErrorText(e), failed: true });
      setDeleting(null);
      await listSwr.mutate().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function openEditById(id: string) {
    setNotice(null);
    if (detailSwr.data?.id === id) {
      setSelectedId(id);
      setFormState({ mode: "edit", id, initial: toCustomFrameworkInput(detailSwr.data) });
      return;
    }
    setBusy(true);
    try {
      const detail = await fetchCustomFramework(id);
      setSelectedId(id);
      setFormState({ mode: "edit", id, initial: toCustomFrameworkInput(detail) });
    } catch (e) {
      setNotice({ text: customFrameworkErrorText(e), failed: true });
    } finally {
      setBusy(false);
    }
  }

  const columns: Column<CustomFrameworkListItem>[] = [
    {
      id: "name",
      header: "Name",
      mobile: "title",
      cell: (fw) => (
        <button
          type="button"
          onClick={() => {
            setSelectedId(fw.id);
            setFormState(null);
          }}
          className="break-words text-left font-medium text-[var(--fg)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] rounded-sm"
        >
          {fw.name}
        </button>
      ),
    },
    {
      id: "version",
      header: "Version",
      mobile: "supporting",
      cell: (fw) => <span className="text-[var(--fg-muted)]">{fw.version || "—"}</span>,
    },
    {
      id: "requirements",
      header: "Requirements",
      align: "right",
      mobile: "status",
      cell: (fw) => <span className="tabular-nums text-[var(--fg)]">{fw.requirements_count}</span>,
    },
    {
      id: "actions",
      header: "",
      align: "right",
      mobile: "supporting",
      cell: (fw) => (
        <HStack gap="xs" className="flex-wrap justify-end">
          <Button
            size="xs"
            variant="secondary"
            aria-label={`View ${fw.name}`}
            onClick={() => {
              setSelectedId(fw.id);
              setFormState(null);
            }}
          >
            View
          </Button>
          {mayChange && (
            <>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                aria-label={`Edit ${fw.name}`}
                onClick={() => void openEditById(fw.id)}
              >
                Edit
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                aria-label={`Delete ${fw.name}`}
                onClick={() => setDeleting({ id: fw.id, name: fw.name })}
              >
                Delete
              </Button>
            </>
          )}
        </HStack>
      ),
    },
  ];

  return (
    <Section
      eyebrow="Compliance"
      title="Custom frameworks"
      description={DESCRIPTION}
      spacing="sm"
      actions={
        mayChange ? (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => {
              setFormState({ mode: "create", initial: emptyFrameworkInput() });
              setNotice(null);
            }}
          >
            New framework
          </Button>
        ) : undefined
      }
    >
      <VStack gap="md">
        {isAdmin && !mayChange && (
          <Card density="compact" variant="warning">
            <p className="text-[var(--text-xs)] text-[var(--fg)]">
              You can read custom frameworks here. To create, change, or delete them, sign in with your authenticator
              code. Set it up under Account security if you have none, then sign in again.
            </p>
          </Card>
        )}

        <div aria-live="polite">
          {notice && (
            <p
              role={notice.failed ? "alert" : "status"}
              className={`break-words text-[var(--text-sm)] ${notice.failed ? "text-[var(--status-danger)]" : "text-[var(--fg-muted)]"}`}
            >
              {notice.text}
            </p>
          )}
        </div>

        {formState && mayChange && (
          <CustomFrameworkForm
            mode={formState.mode}
            initial={formState.initial}
            busy={busy}
            onSubmit={save}
            onCancel={() => setFormState(null)}
          />
        )}

        <QueryBoundary
          query={listQuery}
          unavailableMessage="Custom compliance frameworks created by your organisation."
          skeleton={<Skeleton className="h-32 w-full" />}
        >
          {(frameworks) =>
            frameworks.length === 0 ? (
              <EmptyState
                variant="bordered"
                title="No custom frameworks yet"
                description={
                  mayChange
                    ? "Create a custom framework to track your own requirements against Tricognita controls."
                    : "An administrator with two-step sign-in can add custom frameworks."
                }
              />
            ) : (
              <DataTable
                caption="Custom frameworks"
                rows={frameworks}
                columns={columns}
                getRowKey={(fw) => fw.id}
              />
            )
          }
        </QueryBoundary>

        {selectedId && !formState && (
          detailSwr.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : detailSwr.error ? (
            isDeniedError(detailSwr.error) ? (
              <NotAuthorizedState subject="this custom framework" askWho="an administrator" />
            ) : (
              <ErrorState
                title="Could not load this framework"
                description={customFrameworkErrorText(detailSwr.error)}
                action={
                  <Button size="sm" variant="secondary" onClick={() => void detailSwr.mutate()}>
                    Try again
                  </Button>
                }
              />
            )
          ) : detailSwr.data ? (
            <CustomFrameworkDetail
              framework={detailSwr.data}
              mayChange={mayChange}
              busy={busy}
              onEdit={() =>
                setFormState({
                  mode: "edit",
                  id: detailSwr.data!.id,
                  initial: toCustomFrameworkInput(detailSwr.data!),
                })
              }
              onDelete={() => setDeleting({ id: detailSwr.data!.id, name: detailSwr.data!.name })}
              onClose={() => setSelectedId(null)}
            />
          ) : null
        )}

        <ConfirmDangerous
          open={deleting !== null}
          onClose={() => setDeleting(null)}
          onConfirm={confirmDelete}
          title="Delete custom framework?"
          description={`This permanently deletes ${deleting?.name ?? "this framework"}. Your cloud resources and control results are not changed.`}
          confirmPhrase={deleting?.name ?? "DELETE"}
          confirmLabel="Delete framework"
          loading={busy}
        />
      </VStack>
    </Section>
  );
}
