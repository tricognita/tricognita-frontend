import Link from "next/link";

/** Shown (status 404) for unknown product URLs and for every gated legacy route. Static: no data, no echoed path. */
export default function ProductNotFound() {
  return (
    <div style={{ padding: "48px 24px", maxWidth: 640 }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>This page is not available in the beta</h1>
      <p style={{ marginBottom: 16 }}>
        This area is not part of the current beta, so nothing is shown here. Your cloud data and
        controls are in Overview, Controls, Findings, Assurance and Reports.
      </p>
      <Link href="/dashboard/overview">Go to Overview</Link>
    </div>
  );
}
