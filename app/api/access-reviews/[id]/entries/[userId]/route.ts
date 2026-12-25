/** PUT {"decision": "keep" | "remove"} for one user of a review. */
import { accessReviewUpstream, checkIds } from "@/lib/access-reviews-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string; userId: string }> }): Promise<Response> {
  const { id, userId } = await params;
  const body = await req.text();
  return accessReviewUpstream({
    method: "PUT", path: `/api/access-reviews/${id}/entries/${encodeURIComponent(userId)}`, body,
    contentType: "application/json", precheck: checkIds(id, userId),
  });
}
