/** PUT {"role_id": id or null} gives one user a custom role, or takes theirs away. */
import { checkUserId, customRoleUpstream } from "@/lib/custom-roles-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ userId: string }> }): Promise<Response> {
  const { userId } = await params;
  const body = await req.text();
  return customRoleUpstream({
    method: "PUT", path: `/api/custom-roles/people/${encodeURIComponent(userId)}`, body,
    contentType: "application/json", precheck: checkUserId(userId),
  });
}
