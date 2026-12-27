import type { Metadata } from "next";
import { Suspense } from "react";
import { SbomLicensesScreen } from "./SbomLicensesScreen";

export const metadata: Metadata = {
  title: "Component licences · Tricognita",
  description: "Licence results for one software bill of materials.",
};

export default async function SbomLicensesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // useSearchParams inside SbomLicensesScreen needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <SbomLicensesScreen sbomId={id} />
    </Suspense>
  );
}
