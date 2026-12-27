import type { Metadata } from "next";
import { KubernetesClustersScreen } from "./KubernetesClustersScreen";

export const metadata: Metadata = {
  title: "Running clusters · Kubernetes security · Tricognita",
  description: "Latest workload and access-rights checks sent by your running Kubernetes clusters.",
};

export default function Page() {
  return <KubernetesClustersScreen />;
}
