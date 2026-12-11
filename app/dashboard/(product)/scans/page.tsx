import type { Metadata } from "next";
import { ScansScreen } from "./ScansScreen";

export const metadata: Metadata = {
  title: "Extended scans · Tricognita",
  description: "Extended scans of your connected cloud accounts: status, engine, and results by verdict.",
};

export default function ScansPage() {
  return <ScansScreen />;
}
