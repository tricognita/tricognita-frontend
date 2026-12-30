import { postIaCPatchPreviewRoute } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => postIaCPatchPreviewRoute(req);
