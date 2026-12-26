import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/sessions: where the signed-in person is signed in, in this organisation. */
export async function GET(): Promise<Response> {
  return callUpstream({
    path: "/api/sessions",
    validate: (b) => (Array.isArray((b as { sessions?: unknown } | null)?.sessions) ? null : "missing sessions"),
  });
}

/** DELETE /api/sessions: ends every other session of that person. The one asking stays signed in. */
export async function DELETE(): Promise<Response> {
  return callUpstream({ path: "/api/sessions?keep=current", method: "DELETE" });
}
