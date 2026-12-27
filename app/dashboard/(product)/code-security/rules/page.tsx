import type { Metadata } from "next";
import { CodeRuleParityScreen } from "./CodeRuleParityScreen";

export const metadata: Metadata = {
  title: "Rule parity · Code security · Tricognita",
  description: "Which infrastructure-code rules match a check in the running cloud, and which have none and why.",
};

export default function CodeRuleParityPage() {
  return <CodeRuleParityScreen />;
}
