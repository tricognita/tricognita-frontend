import type { Metadata } from "next";
import { ProblemsScreen } from "./ProblemsScreen";

export const metadata: Metadata = {
  title: "All problems · Tricognita",
  description: "Open problems from every source in one list, most urgent first.",
};

export default function Page() {
  return <ProblemsScreen />;
}
