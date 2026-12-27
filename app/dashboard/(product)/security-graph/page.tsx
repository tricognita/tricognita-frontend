import type { Metadata } from "next";
import { Suspense } from "react";
import { SecurityGraphScreen } from "./SecurityGraphScreen";

export const metadata: Metadata = {
  title: "Security graph · Tricognita",
  description: "How identities, workloads, networks and data in your connected AWS accounts relate.",
};

export default function SecurityGraphPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <SecurityGraphScreen />
    </Suspense>
  );
}
