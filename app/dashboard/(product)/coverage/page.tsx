import type { Metadata } from "next";
import { CoverageScreen } from "./CoverageScreen";

export const metadata: Metadata = {
  title: "Coverage · Tricognita",
  description: "What was checked in your connected accounts, what was not, and why.",
};

export default function Page() {
  return <CoverageScreen />;
}
