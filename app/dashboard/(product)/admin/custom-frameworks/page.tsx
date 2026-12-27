import type { Metadata } from "next";
import { CustomFrameworksScreen } from "./CustomFrameworksScreen";

export const metadata: Metadata = {
  title: "Custom frameworks · Administration · Tricognita",
  description: "Define your own compliance frameworks and map requirements to Tricognita controls.",
};

export default function CustomFrameworksPage() {
  return <CustomFrameworksScreen />;
}
