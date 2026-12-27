import { getCodeRuleParity } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// GET /api/code/rule-parity: maps infrastructure-code rules to running-cloud checks or explains why there is none.
export const GET = (): Promise<Response> => getCodeRuleParity();
