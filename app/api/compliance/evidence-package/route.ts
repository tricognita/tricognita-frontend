import { downloadEvidencePackageRoute } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/compliance/evidence-package?framework=<built-in or custom id>: streams the ZIP archive untouched.
export const GET = (req: Request): Promise<Response> => downloadEvidencePackageRoute(req);
