import type { Metadata } from "next";
import { Suspense } from "react";
import { ComponentsScreen } from "./ComponentsScreen";

export const metadata: Metadata = {
  title: "Software components · Tricognita",
  description: "The packages your software is made of, from your bills of materials and lock files.",
};

export default function ComponentsPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <ComponentsScreen />
    </Suspense>
  );
}
