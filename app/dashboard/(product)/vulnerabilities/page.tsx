import type { Metadata } from "next";
import { Suspense } from "react";
import { VulnerabilitiesScreen } from "./VulnerabilitiesScreen";

export const metadata: Metadata = {
  title: "Vulnerabilities · Tricognita",
  description: "Package vulnerabilities in your cloud, the most urgent first.",
};

export default function VulnerabilitiesPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <VulnerabilitiesScreen />
    </Suspense>
  );
}
