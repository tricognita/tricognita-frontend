/** GET /api/access-reviews/{id}/export: a completed review as a CSV file. */
import { accessReviewUpstream, checkIds } from "@/lib/access-reviews-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return accessReviewUpstream({
    path: `/api/access-reviews/${id}/export`, precheck: checkIds(id),
    raw: { contentTypes: ["text/csv"], passHeaders: ["Content-Disposition"] },
  });
}
