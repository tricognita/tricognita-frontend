import type { Metadata } from "next";
import { AttackPathsScreen } from "./AttackPathsScreen";

export const metadata: Metadata = {
  title: "Attack paths · Tricognita",
  description: "How an attacker could reach full control or data in your connected AWS accounts.",
};

export default function AttackPathsPage() {
  return <AttackPathsScreen />;
}
