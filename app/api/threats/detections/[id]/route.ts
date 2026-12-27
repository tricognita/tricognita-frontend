import { getDetection, updateDetectionStatus } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/threats/detections/{id}: detail with timeline and linked assets.
// PATCH /api/threats/detections/{id}: open or close a detection with a required reason.
export const GET = async (_req: Request, ctx: Ctx): Promise<Response> => getDetection((await ctx.params).id);
export const PATCH = async (req: Request, ctx: Ctx): Promise<Response> => updateDetectionStatus(req, (await ctx.params).id);
