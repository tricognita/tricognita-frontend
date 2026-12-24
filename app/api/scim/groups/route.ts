/** GET /api/scim/groups: the groups the identity provider has sent, with their role mapping. */
import { scimUpstream } from "@/lib/scim-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => scimUpstream({ path: "/api/scim/groups" });
