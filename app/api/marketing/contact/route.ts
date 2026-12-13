import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { notifyNewLead } from "@/lib/notify";
import { Redis } from "@upstash/redis";
import { checkLimit, recordFailure, clientIpFromHeaders } from "@/lib/rate-limit";
import { honeypotTripped, leadRateKey } from "@/lib/lead-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const contactSchema = z.object({
  company: z.string().min(1, "Company is required").max(200, "Company is too long"),
  provider: z.string().min(1, "Provider is required").max(64, "Provider is too long"),
  size: z.string().min(1, "Team size is required").max(64, "Team size is too long"),
  email: z.string().max(254, "Email is too long").email("Valid email is required"),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    // Bots that fill the hidden field get a generic success; nothing is stored or emailed.
    if (honeypotTripped(body)) return NextResponse.json({ success: true });

    // Per-IP limit: without it a flood sends one email per request and pushes real leads out of the capped list.
    const rlKey = leadRateKey("marketing-contact", clientIpFromHeaders(req));
    const limit = await checkLimit(rlKey);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please try again shortly." },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }
    await recordFailure(rlKey);

    const data = contactSchema.parse(body);
    const email = data.email.trim().toLowerCase();

    const lead = {
      id: `lead_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      company: data.company,
      provider: data.provider,
      size: data.size,
      email,
      status: "pending",
      timestamp: new Date().toISOString(),
    };

    // Persist in Upstash Redis for the dashboard leads list
    const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    // Never report success for a lead we did not store (mirrors /api/leads, which returns 503).
    const unavailable = () =>
      NextResponse.json(
        { error: "We couldn't save your details right now. Please email founders@tricognita.com directly." },
        { status: 503 },
      );
    if (!redisUrl || !redisToken) {
      console.error("[marketing/contact] lead store not configured (no Redis). Lead NOT saved.");
      return unavailable();
    }
    try {
      const redis = new Redis({ url: redisUrl, token: redisToken });
      await redis.lpush("tricognita:marketing:leads", JSON.stringify(lead));
      await redis.ltrim("tricognita:marketing:leads", 0, 499); // same cap as the main lead inbox
    } catch (err) {
      console.error("[marketing/contact] lead store write failed:", err);
      return unavailable();
    }

    // In-app notification (admin dashboard bell) + email via centralized dispatcher
    notifyNewLead(data.company, email, data.provider, data.size).catch((err) =>
      console.error("[marketing/contact] notify failed:", err)
    );

    return NextResponse.json({ success: true, leadId: lead.id });
  } catch (error) {
    console.error("[marketing/contact] error:", error);
    if (error && typeof error === "object" && "issues" in error && Array.isArray((error as any).issues)) {
      return NextResponse.json({ error: (error as any).issues[0].message }, { status: 400 });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
