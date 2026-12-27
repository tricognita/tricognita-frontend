/** POST /api/access-reviews/{id}/complete: every entry must be decided. */
import { accessReviewUpstream, checkIds } from "@/lib/access-reviews-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return accessReviewUpstream({ method: "POST", path: `/api/access-reviews/${id}/complete`, precheck: checkIds(id) });
}
