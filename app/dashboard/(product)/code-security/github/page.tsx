import type { Metadata } from "next";
import { Suspense } from "react";
import { GitHubScreen } from "./GitHubScreen";

export const metadata: Metadata = {
  title: "GitHub pull requests · Tricognita",
  description: "Check pull requests before they are merged.",
  // The address holds a one-time code when GitHub sends the person back.
  referrer: "no-referrer",
};

export default function GitHubPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <GitHubScreen />
    </Suspense>
  );
}
