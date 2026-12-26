import type { Metadata } from "next";
import { ThreatsScreen } from "./ThreatsScreen";

export const metadata: Metadata = {
  title: "Threats · Tricognita",
  description: "Signs of an attack in your connected AWS accounts, and the detection that is missing.",
};

export default function Page() {
  return <ThreatsScreen />;
}
