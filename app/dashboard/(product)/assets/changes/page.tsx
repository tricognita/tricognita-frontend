import type { Metadata } from "next";
import { Suspense } from "react";
import { InventoryChangesScreen } from "./InventoryChangesScreen";

export const metadata: Metadata = {
  title: "Asset changes · Tricognita",
  description: "What was added, removed or changed between two scans of a cloud account.",
};

export default function InventoryChangesPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <InventoryChangesScreen />
    </Suspense>
  );
}
