import type { Metadata } from "next";
import { GovernanceScreen } from "./GovernanceScreen";

export const metadata: Metadata = {
  title: "Fix rules and kill switch · Tricognita",
  description: "How automated fixes may run for your organisation, and how to stop them.",
};

export default function RemediationGovernancePage() {
  return <GovernanceScreen />;
}
