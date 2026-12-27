import { listAssignees } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings/assignees: who a finding may be assigned to.
export const GET = (): Promise<Response> => listAssignees();
