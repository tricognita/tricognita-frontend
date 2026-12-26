import type { Metadata } from "next";
import { DataSecurityScreen } from "./DataSecurityScreen";

export const metadata: Metadata = {
  title: "Data security · Tricognita",
  description: "Data stores in your connected AWS accounts: what kind of data they seem to hold and what is wrong with them.",
};

export default function Page() {
  return <DataSecurityScreen />;
}
