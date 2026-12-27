/** GET lists the organisation's access reviews; POST {"due_date"} opens one. */
import { accessReviewUpstream } from "@/lib/access-reviews-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => accessReviewUpstream({ path: "/api/access-reviews" });

export async function POST(req: Request): Promise<Response> {
  return accessReviewUpstream({ method: "POST", path: "/api/access-reviews", body: await req.text(), contentType: "application/json" });
}
