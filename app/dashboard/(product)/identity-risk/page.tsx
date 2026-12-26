import type { Metadata } from "next";
import { Suspense } from "react";
import { IdentityRiskScreen } from "./IdentityRiskScreen";

export const metadata: Metadata = {
  title: "Identity risk · Tricognita",
  description: "Users and roles in your connected AWS accounts, by risk.",
};

export default function IdentityRiskPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <IdentityRiskScreen />
    </Suspense>
  );
}
