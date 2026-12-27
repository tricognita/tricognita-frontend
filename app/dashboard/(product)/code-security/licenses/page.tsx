import type { Metadata } from "next";
import { LicenseRulesScreen } from "./LicenseRulesScreen";

export const metadata: Metadata = {
  title: "Licence rules · Tricognita",
  description: "Choose which SPDX software licences are allowed, forbidden or need review.",
};

export default function LicenseRulesPage() {
  return <LicenseRulesScreen />;
}
