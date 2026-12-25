import type { Metadata } from "next";
import { AccessReviewsScreen } from "./AccessReviewsScreen";

export const metadata: Metadata = {
  title: "Access reviews · Administration · Tricognita",
  description: "Confirm who should still have access to your organisation.",
};

export default function AccessReviewsPage() {
  return <AccessReviewsScreen />;
}
