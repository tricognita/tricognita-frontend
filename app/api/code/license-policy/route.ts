import { getLicensePolicy, updateLicensePolicy } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/code/license-policy: the current version and three SPDX identifier lists.
// PUT /api/code/license-policy: save a new version (ADMIN with two-step verification).
export const GET = (): Promise<Response> => getLicensePolicy();
export const PUT = (req: Request): Promise<Response> => updateLicensePolicy(req);
