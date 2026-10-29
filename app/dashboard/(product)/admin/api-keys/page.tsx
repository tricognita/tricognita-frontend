import type { Metadata } from "next";
import { connection } from "next/server";
import { publicApiBaseUrl } from "@/lib/public-api-url";
import { ApiKeysScreen } from "./ApiKeysScreen";

export const metadata: Metadata = {
  title: "API keys · Administration · Tricognita",
  description: "Keys that let your own systems read your assurance data.",
};

export default async function ApiKeysPage() {
  // Read at request time, so the host is the running deployment's configuration rather than the build machine's.
  await connection();
  return <ApiKeysScreen apiBaseUrl={publicApiBaseUrl()} />;
}
