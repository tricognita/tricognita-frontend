/** GET /api/access-reviews/{id}: one review with its entries. */
import { accessReviewUpstream, checkIds } from "@/lib/access-reviews-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return accessReviewUpstream({ path: `/api/access-reviews/${id}`, precheck: checkIds(id) });
}
