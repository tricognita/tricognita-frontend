import { getApiKeyPolicy, updateApiKeyPolicy } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/api-keys/policy: the organisation's max API key lifetime. PUT updates it (ADMIN + MFA).
export const GET = (): Promise<Response> => getApiKeyPolicy();
export const PUT = (req: Request): Promise<Response> => updateApiKeyPolicy(req);
