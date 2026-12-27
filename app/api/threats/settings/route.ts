import { getThreatSettings, updateThreatSettings } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/threats/settings: event retention days.
// PUT /api/threats/settings: change retention_days (7..365; ADMIN + MFA).
export const GET = (): Promise<Response> => getThreatSettings();
export const PUT = (req: Request): Promise<Response> => updateThreatSettings(req);
