import { createException, listExceptions } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/exceptions: this tenant's risk exceptions. POST: record one (PENDING until a different manager approves).
export const GET = (req: Request): Promise<Response> => listExceptions(req);
export const POST = (req: Request): Promise<Response> => createException(req);
