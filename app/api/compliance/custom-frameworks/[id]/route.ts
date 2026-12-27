import { changeCustomFramework, getCustomFramework } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/compliance/custom-frameworks/{id}: detail with calculated results.
// PUT replaces the framework; DELETE removes it (ADMIN + MFA).
export const GET = async (_req: Request, ctx: Ctx): Promise<Response> => getCustomFramework((await ctx.params).id);
export const PUT = async (req: Request, ctx: Ctx): Promise<Response> => changeCustomFramework(req, "PUT", (await ctx.params).id);
export const DELETE = async (req: Request, ctx: Ctx): Promise<Response> => changeCustomFramework(req, "DELETE", (await ctx.params).id);
