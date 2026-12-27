"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { API_FINDING_STATUSES, API_SEVERITIES, type ApiFindingStatus, type FindingsQuery } from "@/lib/api/current-findings";

/**
 * Check-findings filter state, kept in the URL so a filtered queue can be sent to a colleague.
 * Values are the API's own (status open|fixed|not_assessed|excepted, lowercase severity); the default status is open.
 */

export interface FindingFilterState {
  status: ApiFindingStatus;
  severity: string | null;
  account: string;
  control: string;
  check: string;
  search: string;
  /** "me" or "none"; null means anyone. */
  owner: "me" | "none" | null;
  overdue: boolean;
  set: (key: "status" | "severity" | "account" | "control" | "check" | "q" | "owner" | "overdue", value: string | null) => void;
  clear: () => void;
  isFiltered: boolean;
  query: FindingsQuery;
  /** Stable key for the current filters; a change resets pagination. */
  key: string;
}

export function useCurrentFindingFilters(): FindingFilterState {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const rawStatus = params.get("status")?.toLowerCase() ?? "";
  const status = (API_FINDING_STATUSES as readonly string[]).includes(rawStatus) ? (rawStatus as ApiFindingStatus) : "open";
  const rawSev = params.get("severity")?.toLowerCase() ?? "";
  const severity = (API_SEVERITIES as readonly string[]).includes(rawSev) ? rawSev : null;
  const account = params.get("account") ?? "";
  const control = params.get("control") ?? "";
  const check = params.get("check") ?? "";
  const search = params.get("q") ?? "";
  const rawOwner = params.get("owner");
  const owner = rawOwner === "me" || rawOwner === "none" ? rawOwner : null;
  const overdue = params.get("overdue") === "true";

  // Leaving a text box and pressing a button are two changes in one tick, before the URL updates: build each on the last.
  const latest = React.useRef(params.toString());
  React.useEffect(() => {
    latest.current = params.toString();
  }, [params]);

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(latest.current);
    if (!value) next.delete(key);
    else next.set(key, value);
    const query = next.toString();
    if (query === latest.current) return;
    latest.current = query;
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const query: FindingsQuery = {
    status,
    ...(severity ? { severity: [severity] } : {}),
    ...(account ? { cloud_account_id: account } : {}),
    ...(control ? { control_id: control } : {}),
    ...(check ? { check_id: check } : {}),
    ...(search ? { q: search } : {}),
    ...(owner ? { owner } : {}),
    ...(overdue ? { overdue } : {}),
    limit: 50,
  };

  return {
    status,
    severity,
    account,
    control,
    check,
    search,
    owner,
    overdue,
    set,
    clear: () => {
      latest.current = "view=checks";
      router.replace(`${pathname}?view=checks`, { scroll: false });
    },
    isFiltered: status !== "open" || !!(severity || account || control || check || search || owner || overdue),
    query,
    key: JSON.stringify(query),
  };
}
