import type { Metadata } from "next";
import { CodeScanScreen } from "./CodeScanScreen";

export const metadata: Metadata = {
  title: "Code scan · Tricognita",
  description: "One code scan: what was read, what was found, and how it compares with your account.",
};

export default async function CodeScanPage({ params }: { params: Promise<{ scanId: string }> }) {
  const { scanId } = await params;
  return <CodeScanScreen scanId={scanId} />;
}
