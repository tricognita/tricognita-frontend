import { getAiExplainSettings, updateAiExplainSettings } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings/ai-settings: provider, model, disclosure and whether explanations are enabled.
// PUT /api/findings/ai-settings: turn AI explanations on or off (ADMIN + MFA).
export const GET = (): Promise<Response> => getAiExplainSettings();
export const PUT = (req: Request): Promise<Response> => updateAiExplainSettings(req);
