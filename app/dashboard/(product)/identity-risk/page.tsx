import type { Metadata } from "next";
import { IdentityRiskScreen } from "./IdentityRiskScreen";

export const metadata: Metadata = {
  title: "Identity risk · Tricognita",
  description: "Failing identity checks in your connected AWS accounts.",
};

export default function IdentityRiskPage() {
  return <IdentityRiskScreen />;
}
