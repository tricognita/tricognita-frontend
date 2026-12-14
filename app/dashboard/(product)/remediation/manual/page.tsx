import { redirect } from "next/navigation";

export default function ManualRemediationRedirectPage() {
  redirect("/dashboard/remediation");
}
