import { listDetections } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/threats/detections: threat detections with filters, cursor and source states.
export const GET = (req: Request): Promise<Response> => listDetections(req);
