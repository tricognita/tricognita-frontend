export const dynamic = "force-dynamic";
import { NextResponse } from "next/server";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { PLATFORM_TENANT } from "@/lib/tenant-assign";
import { cookies } from "next/headers";

// Retired. This route used to read a fleet report file from the server's disk,
// which a serverless deployment never has, so it answered 404 "Run a scan first"
// even after scans. Tenant exports are served by the live routes named below.
const LIVE_EXPORTS = {
  page: "/dashboard/reports",
  report: "/api/reports/{id}/download?format=csv|json",
  scan: "/api/scans/{id}/export?format=csv|json",
};

export async function GET() {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) {
    return NextResponse.json({ error: "authentication_required" }, { status: 401 });
  }
  // Platform operators only (also enforced at the edge).
  if (session.tenantId !== PLATFORM_TENANT) {
    return NextResponse.json({ error: "platform_only" }, { status: 403 });
  }
  return NextResponse.json({ error: "export_moved", use: LIVE_EXPORTS }, { status: 410 });
}
