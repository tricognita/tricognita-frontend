import type { Metadata } from "next";
import { ThreatsScreen } from "./ThreatsScreen";

export const metadata: Metadata = {
  title: "Threats · Tricognita",
  description: "Threat detections from CloudTrail and GuardDuty, event retention, and GuardDuty findings.",
};

export default function Page() {
  return <ThreatsScreen />;
}
