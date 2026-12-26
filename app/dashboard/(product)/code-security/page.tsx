import type { Metadata } from "next";
import { CodeSecurityScreen } from "./CodeSecurityScreen";

export const metadata: Metadata = {
  title: "Code security · Tricognita",
  description: "Check infrastructure code, pipelines and secrets before you deploy.",
};

export default function CodeSecurityPage() {
  return <CodeSecurityScreen />;
}
