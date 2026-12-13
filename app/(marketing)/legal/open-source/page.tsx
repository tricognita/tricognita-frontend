import { Container } from "../../../components/marketing/Blocks";

export const metadata = {
  title: "Open-source notices",
  description: "Sources and licences for content used in Tricognita assessments and exports.",
  alternates: { canonical: "/legal/open-source" },
};

export default function OpenSourcePage() {
  return (
    <Container className="py-16">
      <article className="max-w-3xl space-y-5 leading-relaxed text-fg">
        <h1 className="text-3xl font-semibold">Open-source notices</h1>
        <h2 className="text-xl font-semibold">Prowler 5.54.0</h2>
        <p>Copyright © 2024 Toni de la Fuente. Maintained by Prowler Engineering.</p>
        <p>Tricognita uses the unmodified scanner and adapts its check catalogue for assessments and exports.
          Adapted material includes check descriptions, severity ratings, remediation guidance and compliance mappings.</p>
        <p>The upstream portions retain the <a className="underline" href="https://www.apache.org/licenses/LICENSE-2.0.txt">Apache License, Version 2.0</a>.
          See the <a className="underline" href="https://github.com/prowler-cloud/prowler/tree/dc8ad4a80bf8">upstream source</a> for the original material.</p>
        <p>Project names identify their authors and sources. No endorsement is implied.</p>
      </article>
    </Container>
  );
}
