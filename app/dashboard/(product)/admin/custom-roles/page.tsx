import type { Metadata } from "next";
import { CustomRolesScreen } from "./CustomRolesScreen";

export const metadata: Metadata = {
  title: "Custom roles · Administration · Tricognita",
  description: "Limit what people in your organisation can do.",
};

export default function CustomRolesPage() {
  return <CustomRolesScreen />;
}
