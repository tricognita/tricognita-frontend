import type { Metadata } from "next";
import { Suspense } from "react";
import { AiAssetsScreen } from "./AiAssetsScreen";

export const metadata: Metadata = {
  title: "AI assets · Tricognita",
  description: "AI resources recorded by scans of your connected AWS accounts.",
};

export default function AiAssetsPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <AiAssetsScreen />
    </Suspense>
  );
}
