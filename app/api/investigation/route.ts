import { postInvestigationRoute } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => postInvestigationRoute(req);
