"use client";

import { useSessionKeepAlive } from "@/lib/session-refresh";

/** Renews the 15-minute session while any dashboard page is open (AUD-12). Renders nothing. */
export function SessionKeepAlive(): null {
  useSessionKeepAlive();
  return null;
}
