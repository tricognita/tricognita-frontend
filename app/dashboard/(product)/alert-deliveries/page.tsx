import type { Metadata } from "next";
import { AlertDeliveriesScreen } from "./AlertDeliveriesScreen";

export const metadata: Metadata = {
  title: "Alert delivery · Operations · Tricognita",
  description: "Whether each alert reached its destination, and what to do when it did not.",
};

export default function AlertDeliveriesPage() {
  return <AlertDeliveriesScreen />;
}
