import type { Metadata } from "next";
import { ScanDetailScreen } from "./ScanDetailScreen";

export const metadata: Metadata = {
  title: "Extended scan · Tricognita",
  description: "One extended scan: progress, results by verdict, coverage and export.",
};

export default async function ScanDetailPage({ params }: { params: Promise<{ scanId: string }> }) {
  const { scanId } = await params;
  return <ScanDetailScreen scanId={scanId} />;
}
