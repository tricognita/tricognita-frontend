import { rotateApiKeyHandler } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// POST /api/api-keys/{id}/rotate: mints a replacement key and expires the old one after grace_hours (ADMIN + MFA).
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return rotateApiKeyHandler(req, id);
}
