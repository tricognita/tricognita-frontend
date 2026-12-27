import { listFindings } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings: current findings (status, severity, account, check/control, q, cursor, limit).
export const GET = (req: Request): Promise<Response> => listFindings(req);
