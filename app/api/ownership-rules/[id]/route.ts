import { changeRule } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
// PUT /api/ownership-rules/{id}: another owner. DELETE removes the rule.
export const PUT = async (req: Request, ctx: Ctx): Promise<Response> => changeRule(req, "PUT", (await ctx.params).id);
export const DELETE = async (req: Request, ctx: Ctx): Promise<Response> => changeRule(req, "DELETE", (await ctx.params).id);
