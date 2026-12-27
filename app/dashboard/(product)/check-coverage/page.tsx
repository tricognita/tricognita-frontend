import type { Metadata } from "next";
import { EngineCoverageScreen } from "./EngineCoverageScreen";

export const metadata: Metadata = {
  title: "Check coverage · Tricognita",
  description: "Which check engines and result sources have run, when they last succeeded, and what is missing or out of date.",
};

export default function Page() {
  return <EngineCoverageScreen />;
}
