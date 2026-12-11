import type { Metadata } from "next";
import { SecurityScreen } from "./SecurityScreen";

export const metadata: Metadata = {
  title: "Account security · Tricognita",
  description: "Two-step sign-in for your account.",
};

export default function AccountSecurityPage() {
  return <SecurityScreen />;
}
