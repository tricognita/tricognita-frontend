import type { Metadata } from "next";
import { ThreatDetailScreen } from "./ThreatDetailScreen";

export const metadata: Metadata = {
  title: "Detection · Threats · Tricognita",
  description: "Details, linked assets, event timeline, and status for one threat detection.",
};

export default async function ThreatDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let decoded = id;
  try {
    decoded = decodeURIComponent(id);
  } catch {
    // Keep as given so it resolves to "not found".
  }
  return <ThreatDetailScreen detectionId={decoded} />;
}
