import { changeCustomFramework, listCustomFrameworks } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/compliance/custom-frameworks: list custom frameworks. POST creates one (ADMIN + MFA).
export const GET = (): Promise<Response> => listCustomFrameworks();
export const POST = (req: Request): Promise<Response> => changeCustomFramework(req, "POST");
