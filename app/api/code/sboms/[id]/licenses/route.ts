import { getSbomLicenses } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/code/sboms/{id}/licenses?status=&cursor=&limit=: evaluated component licences with whole-list counts.
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return getSbomLicenses(req, id);
}
