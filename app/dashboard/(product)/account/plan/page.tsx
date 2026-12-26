import type { Metadata } from "next";
import { PlanScreen } from "./PlanScreen";

export const metadata: Metadata = {
  title: "Plan and usage · Tricognita",
  description: "The plan your organisation is on and how much of it is in use.",
};

export default function Page() {
  return <PlanScreen />;
}
