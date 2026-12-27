import type { Metadata } from "next";
import { KubernetesScreen } from "./KubernetesScreen";

export const metadata: Metadata = {
  title: "Kubernetes security · Tricognita",
  description: "Failed checks on your Amazon EKS clusters and on workload files you check here.",
};

export default function Page() {
  return <KubernetesScreen />;
}
