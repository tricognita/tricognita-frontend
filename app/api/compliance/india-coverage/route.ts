import { getIndiaCoverageRoute } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Promise<Response> => getIndiaCoverageRoute();
