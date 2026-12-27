import type { Metadata } from "next";
import { Suspense } from "react";
import { AssetsScreen } from "./AssetsScreen";

export const metadata: Metadata = {
  title: "Assets · Tricognita",
  description: "Resources recorded by scans of your connected cloud accounts.",
};

export default function AssetsPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <AssetsScreen />
    </Suspense>
  );
}
