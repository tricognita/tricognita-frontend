import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  title: "Not available in this beta · Tricognita",
  robots: { index: false },
};

/**
 * Middleware (lib/legacy-gate.ts) rewrites every legacy dashboard route that is
 * not on the beta allow-list to this page. It answers with a real 404 through
 * the product shell's not-found.tsx, so the status is honest and no figures,
 * tenant data or requested path are rendered.
 */
export default function BetaUnavailablePage(): never {
  notFound();
}
