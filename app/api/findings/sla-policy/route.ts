import { getSlaPolicy, updateSlaPolicy } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings/sla-policy: the days to fix per severity. PUT replaces them (ADMIN).
export const GET = (): Promise<Response> => getSlaPolicy();
export const PUT = (req: Request): Promise<Response> => updateSlaPolicy(req);
