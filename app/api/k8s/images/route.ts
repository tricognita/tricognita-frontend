import { postK8sImagesRoute } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request): Promise<Response> => postK8sImagesRoute(req);
