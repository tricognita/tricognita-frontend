import type { Metadata } from "next";
import { Suspense } from "react";
import { OwnershipScreen } from "./OwnershipScreen";

export const metadata: Metadata = {
  title: "Ownership · Tricognita",
  description: "Rules that say who owns which cloud resources.",
};

export default function OwnershipPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <OwnershipScreen />
    </Suspense>
  );
}
