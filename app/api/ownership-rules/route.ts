import { changeRule, listRules } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/ownership-rules: who owns which resources. POST adds a rule.
export const GET = (): Promise<Response> => listRules();
export const POST = (req: Request): Promise<Response> => changeRule(req, "POST");
