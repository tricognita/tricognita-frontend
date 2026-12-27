import type { Metadata } from "next";
import { BenchmarkCoverageScreen } from "./BenchmarkCoverageScreen";

export const metadata: Metadata = {
  title: "Benchmark coverage · Kubernetes security · Tricognita",
  description: "Which Kubernetes benchmark controls this scanner checks, which it checks only partly, and which are not checked.",
};

export default function Page() {
  return <BenchmarkCoverageScreen />;
}
