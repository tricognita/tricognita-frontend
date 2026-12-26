import type { Metadata } from "next";
import { Suspense } from "react";
import { ContainersScreen } from "./ContainersScreen";

export const metadata: Metadata = {
  title: "Containers · Tricognita",
  description: "The container images that run in your cloud.",
};

export default function ContainersPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <ContainersScreen />
    </Suspense>
  );
}
