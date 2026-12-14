import { NextRequest } from "next/server";
import { proxyV1 } from "@/lib/v1-proxy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  return proxyV1(req, (await ctx.params).path);
}

export async function HEAD(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  return proxyV1(req, (await ctx.params).path);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  return proxyV1(req, (await ctx.params).path);
}
