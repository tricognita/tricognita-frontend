import type { Metadata } from "next";
import { connection } from "next/server";
import { publicApiBaseUrl } from "@/lib/public-api-url";
import { SettingsScreen } from "./SettingsScreen";

export const metadata: Metadata = {
  title: "Settings · Administration · Tricognita",
  description: "Your organisation and the control baseline Tricognita verifies for it.",
};

export default async function SettingsPage() {
  // Read at request time: the public API address is the running deployment's configuration.
  await connection();
  return <SettingsScreen apiBaseUrl={publicApiBaseUrl()} />;
}
