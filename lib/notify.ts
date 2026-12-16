/**
 * Tricognita Server Notification Helper
 * ──────────────────────────────────────────────────────────────────────────────
 * Sends EVERY security / commercial / lifecycle event to TWO channels:
 *   1. In-App Notification Feed: pushes a JSON event into Redis (tenant-scoped
 *      and platform-admin keys) so /api/notifications shows live alerts.
 *   2. Email: sends via pluggable server-side transports (`test-sink`,
 *      `webhook`, `resend`, `smtp`, or lazy `@aws-sdk/client-ses`) selected
 *      from `NOTIFY_TRANSPORT` / environment configuration.
 *
 * Non-blocking for fire-and-forget callers: never throws to callers.
 */

import { appendFile, mkdir } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { Redis } from "@upstash/redis";
import { resolveAppBaseUrl } from "./invitation";

// ── Types ─────────────────────────────────────────────────────────────────────

export type NotifyType =
  | "new_user"        // self-registration or admin invite
  | "user_updated"    // role change, status change
  | "new_contact"     // public contact form submission
  | "new_lead"        // founding access / marketing form
  | "scan_complete"   // cloud scan finished
  | "critical_finding"// CRITICAL severity finding detected
  | "action_approved" // ARIA remediation action approved
  | "action_rejected" // ARIA remediation action rejected
  | "jit_approved"    // Zero-trust JIT access approved
  | "jit_rejected"    // Zero-trust JIT access rejected
  | "jit_requested"   // Zero-trust JIT access requested
  | "healing_mode"    // ARIA healing mode changed
  | "api_key_created" // new API key generated
  | "incident"        // security incident
  | "info";           // generic informational

export interface NotifyPayload {
  /** Event type — maps to an icon/colour in the dashboard */
  type: NotifyType;
  /** Short headline shown in the notification bell */
  title: string;
  /** Longer description shown in the notification panel */
  body: string;
  /**
   * Tenant ownership of the event. When set, the event is also written to
   * `tricognita:notifications:tenant:{tenantId}` so non-ADMIN users of that
   * tenant can see it via /api/notifications. When omitted, the event is
   * considered platform-level (new contact, new lead, etc.) and only
   * platform ADMINs see it.
   */
  tenantId?: string;
  /** Override the in-app notification's list key (default: tricognita:notifications:admin) */
  listKey?: string;
  /** Email recipients. If empty, no email is sent. */
  emailTo?: string[];
  /** Email subject line */
  emailSubject?: string;
  /** Plain-text email body */
  emailText?: string;
  /** HTML email body (optional) */
  emailHtml?: string;
}

export const ADMIN_NOTIF_KEY = "tricognita:notifications:admin";
export function tenantNotifKey(tenantId: string): string {
  return `tricognita:notifications:tenant:${tenantId}`;
}

export interface EmailLog {
  id: string;
  type: NotifyType;
  from_email: string;
  to_email: string;
  subject: string;
  status: "sent" | "failed";
  error?: string;
  timestamp: string;
}

export type EmailResult = { ok: true } | { ok: false; reason: "not_configured" | "send_failed" };
export type NotifyTransportKind = "test-sink" | "webhook" | "resend" | "smtp" | "ses" | "unconfigured";
export type EnvMap = Record<string, string | undefined>;

export interface CapturedEmail {
  from: string;
  to: string[];
  subject: string;
  text: string;
  sentAt: string;
}

export interface SendPlainEmailInput {
  from: string;
  to: string[];
  subject: string;
  text: string;
  timeoutMs?: number;
  env?: EnvMap;
}

// ── Test mail sink (in-memory + optional JSONL capture) ────────────────────────

const MAX_CAPTURED_EMAILS = 500;
const _capturedEmails: CapturedEmail[] = [];

export function getCapturedEmails(): CapturedEmail[] {
  return _capturedEmails.map((m) => ({ ...m, to: [...m.to] }));
}

export function clearCapturedEmails(): void {
  _capturedEmails.length = 0;
}

// ── Redis client (lazy singleton) ─────────────────────────────────────────────

let _redis: Redis | null = null;
function getRedis(): Redis | null {
  if (_redis) return _redis;
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  _redis = new Redis({ url, token });
  return _redis;
}

async function logEmail(redis: Redis | null, log: EmailLog) {
  if (!redis) return;
  try {
    await redis.lpush("tricognita:email:logs", JSON.stringify(log));
    await redis.ltrim("tricognita:email:logs", 0, 499);
  } catch (err) {
    console.error("[notify] Failed to record email log:", err);
  }
}

// ── Environment & address resolution ──────────────────────────────────────────

function resolveAlertEmail(env: EnvMap = process.env): string {
  return (env.ALERT_TO_EMAIL || env.NOTIFY_ALERT_EMAIL || "alerts@tricognita.com").trim();
}

function resolveSupportEmail(env: EnvMap = process.env): string {
  return (env.SUPPORT_EMAIL || env.CONTACT_TO_EMAIL || "support@tricognita.com").trim();
}

function routeEmail(type: NotifyType, env: EnvMap = process.env): string {
  if (
    type === "critical_finding" ||
    type === "jit_requested" ||
    type === "healing_mode" ||
    type === "scan_complete"
  ) {
    return (env.NOTIFY_ALERTS_FROM_EMAIL || env.NOTIFY_FROM_EMAIL || "alerts@tricognita.com").trim();
  }
  return (env.NOTIFY_FROM_EMAIL || env.INVITE_FROM_EMAIL || "info@tricognita.com").trim();
}

function notifyLink(pathname: string, env: EnvMap = process.env): string {
  const clean = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const base = resolveAppBaseUrl(env);
  return base.ok ? `${base.url}${clean}` : clean;
}

function isHttpUrl(raw: string | undefined): raw is string {
  if (!raw?.trim()) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function parseSmtpConfig(env: EnvMap): {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
} | null {
  const rawUrl = env.NOTIFY_SMTP_URL?.trim();
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== "smtp:" && u.protocol !== "smtps:") return null;
      if (!u.hostname) return null;
      const secure = u.protocol === "smtps:";
      const port = u.port ? Number(u.port) : secure ? 465 : 587;
      if (!Number.isFinite(port) || port <= 0) return null;
      return {
        host: u.hostname,
        port,
        secure,
        user: u.username ? decodeURIComponent(u.username) : undefined,
        pass: u.password ? decodeURIComponent(u.password) : undefined,
      };
    } catch {
      return null;
    }
  }
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  const secure = env.SMTP_SECURE === "true";
  const parsedPort = env.SMTP_PORT ? Number(env.SMTP_PORT) : secure ? 465 : 587;
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 587;
  return {
    host,
    port,
    secure,
    user: env.SMTP_USER?.trim() || undefined,
    pass: env.SMTP_PASS || undefined,
  };
}

export function resolveNotifyTransport(env: EnvMap = process.env): NotifyTransportKind {
  const explicit = (env.NOTIFY_TRANSPORT || "").trim().toLowerCase();
  if (explicit === "test-sink" || explicit === "sink" || explicit === "memory") return "test-sink";
  if (explicit === "webhook") return "webhook";
  if (explicit === "resend") return "resend";
  if (explicit === "smtp") return "smtp";
  if (explicit === "ses") return "ses";
  if (env.NOTIFY_TEST_SINK_PATH?.trim()) return "test-sink";
  if (env.NOTIFY_WEBHOOK_URL?.trim()) return "webhook";
  if (env.RESEND_API_KEY?.trim()) return "resend";
  if (env.SMTP_HOST?.trim() || env.NOTIFY_SMTP_URL?.trim()) return "smtp";
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) return "ses";
  return "unconfigured";
}

export function checkNotificationTransport(env: EnvMap = process.env): {
  configured: boolean;
  transport: NotifyTransportKind;
  details?: string;
  error?: string;
} {
  const transport = resolveNotifyTransport(env);
  switch (transport) {
    case "test-sink":
      return {
        configured: true,
        transport,
        details: env.NOTIFY_TEST_SINK_PATH?.trim()
          ? "Test mail sink configured (memory + JSONL)"
          : "Test mail sink configured (in-memory)",
      };
    case "webhook":
      return isHttpUrl(env.NOTIFY_WEBHOOK_URL)
        ? { configured: true, transport, details: "Webhook notification transport configured" }
        : { configured: false, transport, error: "NOTIFY_WEBHOOK_URL is missing or invalid" };
    case "resend":
      return env.RESEND_API_KEY?.trim()
        ? { configured: true, transport, details: "Resend email transport configured" }
        : { configured: false, transport, error: "RESEND_API_KEY is missing" };
    case "smtp":
      return parseSmtpConfig(env)
        ? { configured: true, transport, details: "SMTP email transport configured" }
        : { configured: false, transport, error: "SMTP_HOST or NOTIFY_SMTP_URL is missing or invalid" };
    case "ses":
      return env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
        ? { configured: true, transport, details: "AWS SES transport configured" }
        : { configured: false, transport, error: "AWS SES credentials missing" };
    default:
      return {
        configured: false,
        transport: "unconfigured",
        error: "Email transport not configured",
      };
  }
}

// ── Pluggable transport senders ───────────────────────────────────────────────

async function sendViaTestSink(o: SendPlainEmailInput, env: EnvMap): Promise<EmailResult> {
  const entry: CapturedEmail = {
    from: o.from,
    to: [...o.to],
    subject: o.subject,
    text: o.text,
    sentAt: new Date().toISOString(),
  };
  if (_capturedEmails.length >= MAX_CAPTURED_EMAILS) _capturedEmails.shift();
  _capturedEmails.push(entry);

  const sinkPath = env.NOTIFY_TEST_SINK_PATH?.trim();
  if (sinkPath) {
    await mkdir(path.dirname(sinkPath), { recursive: true });
    await appendFile(sinkPath, `${JSON.stringify(entry)}\n`, "utf8");
  }
  return { ok: true };
}

async function sendViaWebhook(o: SendPlainEmailInput, env: EnvMap): Promise<EmailResult> {
  const url = env.NOTIFY_WEBHOOK_URL?.trim();
  if (!isHttpUrl(url)) return { ok: false, reason: "not_configured" };
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (env.NOTIFY_WEBHOOK_TOKEN?.trim()) {
    headers.authorization = `Bearer ${env.NOTIFY_WEBHOOK_TOKEN.trim()}`;
  }
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: o.from,
      to: o.to,
      subject: o.subject,
      text: o.text,
      sentAt: new Date().toISOString(),
    }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
  });
  return res.ok ? { ok: true } : { ok: false, reason: "send_failed" };
}

async function sendViaResend(o: SendPlainEmailInput, env: EnvMap): Promise<EmailResult> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) return { ok: false, reason: "not_configured" };
  const endpoint = isHttpUrl(env.RESEND_API_URL) ? env.RESEND_API_URL.trim() : "https://api.resend.com/emails";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      from: o.from,
      to: o.to,
      subject: o.subject,
      text: o.text,
    }),
    signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
  });
  return res.ok ? { ok: true } : { ok: false, reason: "send_failed" };
}

function sanitizeSmtpHeader(v: string): string {
  return v.replace(/[\r\n]+/g, " ").trim();
}

function sendViaSmtp(o: SendPlainEmailInput, env: EnvMap): Promise<EmailResult> {
  const cfg = parseSmtpConfig(env);
  if (!cfg) return Promise.resolve({ ok: false, reason: "not_configured" });

  return new Promise<EmailResult>((resolve) => {
    const timeoutMs = o.timeoutMs ?? 8000;
    let settled = false;
    const done = (result: EmailResult, socket?: net.Socket) => {
      if (settled) return;
      settled = true;
      socket?.destroy();
      resolve(result);
    };

    const socket: net.Socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });

    socket.setTimeout(timeoutMs, () => done({ ok: false, reason: "send_failed" }, socket));
    socket.on("error", () => done({ ok: false, reason: "send_failed" }, socket));

    let buffer = "";
    const waiters: Array<(res: { code: number; lines: string[] }) => void> = [];
    let currentLines: string[] = [];

    const readReply = () =>
      new Promise<{ code: number; lines: string[] }>((resWait) => {
        waiters.push(resWait);
      });

    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      while (true) {
        const idx = buffer.indexOf("\n");
        if (idx === -1) break;
        const raw = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        currentLines.push(raw);
        if (/^\d{3} /.test(raw) || /^\d{3}$/.test(raw)) {
          const code = Number(raw.slice(0, 3));
          const lines = currentLines;
          currentLines = [];
          const w = waiters.shift();
          w?.({ code, lines });
        }
      }
    });

    const cmd = async (line: string, expectPrefix: number) => {
      socket.write(`${line}\r\n`);
      const reply = await readReply();
      if (Math.floor(reply.code / 100) !== expectPrefix) {
        throw new Error(`smtp_unexpected_${reply.code}`);
      }
      return reply;
    };

    void (async () => {
      try {
        const greet = await readReply();
        if (Math.floor(greet.code / 100) !== 2) throw new Error("smtp_greeting");
        await cmd("EHLO tricognita.local", 2);
        if (cfg.user && cfg.pass !== undefined) {
          const token = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass}`, "utf8").toString("base64");
          await cmd(`AUTH PLAIN ${token}`, 2);
        }
        await cmd(`MAIL FROM:<${sanitizeSmtpHeader(o.from)}>`, 2);
        for (const recipient of o.to) {
          await cmd(`RCPT TO:<${sanitizeSmtpHeader(recipient)}>`, 2);
        }
        await cmd("DATA", 3);
        const bodyLines = o.text
          .replace(/\r?\n/g, "\r\n")
          .split("\r\n")
          .map((line) => (line.startsWith(".") ? `.${line}` : line))
          .join("\r\n");
        const message = [
          `From: ${sanitizeSmtpHeader(o.from)}`,
          `To: ${o.to.map(sanitizeSmtpHeader).join(", ")}`,
          `Subject: ${sanitizeSmtpHeader(o.subject)}`,
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=utf-8",
          "",
          bodyLines,
          ".",
        ].join("\r\n");
        await cmd(message, 2);
        socket.write("QUIT\r\n");
        done({ ok: true }, socket);
      } catch {
        done({ ok: false, reason: "send_failed" }, socket);
      }
    })();
  });
}

async function sendViaSes(o: SendPlainEmailInput, env: EnvMap): Promise<EmailResult> {
  const accessKeyId = env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return { ok: false, reason: "not_configured" };
  const { SESClient, SendEmailCommand } = await import("@aws-sdk/client-ses");
  const ses = new SESClient({
    region: env.AWS_REGION || "us-east-1",
    credentials: { accessKeyId, secretAccessKey },
    ...(env.SES_ENDPOINT ? { endpoint: env.SES_ENDPOINT } : {}),
  });
  await ses.send(
    new SendEmailCommand({
      Source: o.from,
      Destination: { ToAddresses: o.to },
      Message: {
        Subject: { Data: o.subject, Charset: "UTF-8" },
        Body: { Text: { Data: o.text, Charset: "UTF-8" } },
      },
    }),
    { abortSignal: AbortSignal.timeout(o.timeoutMs ?? 8000) },
  );
  return { ok: true };
}

/**
 * One bounded attempt (no retry loop, so a request never waits on mail) that reports what happened as a closed set of
 * reasons. The provider's own error text is logged server-side and never returned: it can carry account details.
 */
export async function sendPlainEmail(o: SendPlainEmailInput): Promise<EmailResult> {
  const env = o.env ?? process.env;
  const transport = resolveNotifyTransport(env);
  if (transport === "unconfigured") {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), level: "warn", msg: "email_not_configured", subject: o.subject }));
    return { ok: false, reason: "not_configured" };
  }
  try {
    switch (transport) {
      case "test-sink":
        return await sendViaTestSink(o, env);
      case "webhook":
        return await sendViaWebhook(o, env);
      case "resend":
        return await sendViaResend(o, env);
      case "smtp":
        return await sendViaSmtp(o, env);
      case "ses":
        return await sendViaSes(o, env);
      default:
        return { ok: false, reason: "not_configured" };
    }
  } catch (err) {
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      level: "error",
      msg: "email_send_failed",
      transport,
      subject: o.subject,
      error: err instanceof Error ? err.name : "unknown",
    }));
    return { ok: false, reason: "send_failed" };
  }
}

// ── Main dispatcher ───────────────────────────────────────────────────────────

export async function notify(payload: NotifyPayload): Promise<void> {
  const { type, title, body, tenantId, listKey, emailTo, emailSubject, emailText } = payload;

  const event = {
    id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    type,
    title,
    body,
    tenant_id: tenantId ?? null,
    timestamp: new Date().toISOString(),
    read: false,
  };

  const redis = getRedis();

  // ── 1. In-app notification (Redis) ─────────────────────────────────────────
  try {
    if (redis) {
      const encoded = JSON.stringify(event);
      if (listKey) {
        await redis.lpush(listKey, encoded);
        await redis.ltrim(listKey, 0, 199);
      } else {
        await redis.lpush(ADMIN_NOTIF_KEY, encoded);
        await redis.ltrim(ADMIN_NOTIF_KEY, 0, 199);
        if (tenantId) {
          const tKey = tenantNotifKey(tenantId);
          await redis.lpush(tKey, encoded);
          await redis.ltrim(tKey, 0, 199);
        }
      }
    }
  } catch (err) {
    console.error("[notify] Redis push failed:", err);
  }

  // ── 2. Pluggable Email with Bounded Retries ────────────────────────────────
  if (emailTo && emailTo.length > 0 && emailSubject) {
    const transport = resolveNotifyTransport(process.env);
    let fromEmail = routeEmail(type, process.env);

    if (transport !== "unconfigured") {
      let attempts = 0;
      let success = false;
      let lastReason: string | undefined;

      while (attempts < 3 && !success) {
        attempts++;
        const result = await sendPlainEmail({
          from: fromEmail,
          to: emailTo,
          subject: emailSubject,
          text: emailText ?? body,
        });
        if (result.ok) {
          success = true;
          break;
        }
        lastReason = result.reason;
        if (result.reason === "not_configured") break;
        if (attempts < 3) {
          const defaultAlertsFrom = routeEmail("critical_finding", process.env);
          if (attempts === 2 && fromEmail !== defaultAlertsFrom) {
            fromEmail = defaultAlertsFrom;
          }
          await new Promise((res) => setTimeout(res, attempts * 500));
        }
      }

      await logEmail(redis, {
        id: `email_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        from_email: fromEmail,
        to_email: emailTo.join(", "),
        subject: emailSubject,
        status: success ? "sent" : "failed",
        error: success ? undefined : lastReason,
        timestamp: new Date().toISOString(),
      });

      if (!success && type !== "incident") {
        await notify({
          type: "incident",
          title: "Email Delivery Pipeline Warning",
          body: `Failed to deliver email "${emailSubject}" via ${transport} after ${attempts} attempts.`,
        });
      }
    } else {
      console.warn(
        `[notify] Email transport not configured. Email NOT sent.\n` +
        `  From: ${fromEmail} -> To: ${emailTo.join(", ")}\n` +
        `  Subject: ${emailSubject}`,
      );
    }
  }
}

// ── Convenience helpers for each event type ───────────────────────────────────

export const notifyNewUser = (name: string, email: string, role: string) =>
  notify({
    type: "new_user",
    title: "New User Registered",
    body: `${name} (${email}) joined as ${role}.`,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[Tricognita] New User: ${name} (${role})`,
    emailText: `A new user registered on Tricognita Cloud:\n\nName: ${name}\nEmail: ${email}\nRole: ${role}\nTime: ${new Date().toUTCString()}`,
  });

export const notifyUserInvited = (name: string, email: string, role: string, invitedByEmail: string) =>
  notify({
    type: "new_user",
    title: "Team Member Invited",
    body: `${invitedByEmail} invited ${name} (${email}) as ${role}.`,
    emailTo: [resolveAlertEmail(), email],
    emailSubject: `[Tricognita] You've been invited to Tricognita Cloud`,
    emailText: `Hi ${name},\n\nYou have been invited to join Tricognita as ${role}.\n\nPlease visit ${notifyLink("/login")} to sign in, or contact ${resolveSupportEmail()} if you need help.\n\nThe Tricognita Team`,
  });

export const notifyContactForm = (name: string, email: string, company: string, message: string) =>
  notify({
    type: "new_contact",
    title: `Contact Request from ${name}`,
    body: `${company ? `${company} — ` : ""}${message.slice(0, 140)}`,
    emailTo: [resolveSupportEmail()],
    emailSubject: `[Tricognita] Contact Inquiry from ${name}${company ? ` (${company})` : ""}`,
    emailText: `New contact form submission:\n\nName: ${name}\nEmail: ${email}\nCompany: ${company || "—"}\nTime: ${new Date().toUTCString()}\n\nMessage:\n${message}`,
  });

export const notifyNewLead = (company: string, email: string, provider: string, size: string) =>
  notify({
    type: "new_lead",
    title: `Access Request: ${company}`,
    body: `${email} requested access (${provider}, ${size}).`,
    emailTo: [resolveSupportEmail()],
    emailSubject: `[Tricognita] Access Request — ${company} (${provider})`,
    emailText: `New Commercial Access Request:\n\nCompany: ${company}\nEmail: ${email}\nCloud Provider: ${provider}\nEnvironment Size: ${size}\nTime: ${new Date().toUTCString()}\n\nView requests in Platform Admin -> Overview.`,
  });

export const notifyCriticalFinding = (title: string, resource: string, severity: string, riskScore: number, tenantId?: string) =>
  notify({
    type: "critical_finding",
    title: `${severity} Finding Detected`,
    body: `${title} on ${resource} (risk score ${riskScore}).`,
    tenantId,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[ALERT] ${severity} Finding: ${title}`,
    emailText: `A ${severity} severity security finding has been detected.\n\nFinding: ${title}\nResource: ${resource}\nRisk Score: ${riskScore}\nTime: ${new Date().toUTCString()}\n\nReview in your dashboard:\n${notifyLink("/dashboard/findings")}`,
  });

export const notifyActionApproved = (actionId: string, actionType: string, approvedBy: string, tenantId?: string) =>
  notify({
    type: "action_approved",
    title: "Remediation Approved",
    body: `${actionType} (${actionId}) approved by ${approvedBy}.`,
    tenantId,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[Tricognita] Remediation Approved: ${actionType}`,
    emailText: `A remediation action was approved:\n\nAction: ${actionType}\nID: ${actionId}\nApproved By: ${approvedBy}\nTime: ${new Date().toUTCString()}`,
  });

export const notifyActionRejected = (actionId: string, actionType: string, rejectedBy: string, tenantId?: string) =>
  notify({
    type: "action_rejected",
    title: "Remediation Rejected",
    body: `${actionType} (${actionId}) rejected by ${rejectedBy}.`,
    tenantId,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[Tricognita] Remediation Rejected: ${actionType}`,
    emailText: `A remediation action was rejected:\n\nAction: ${actionType}\nID: ${actionId}\nRejected By: ${rejectedBy}\nTime: ${new Date().toUTCString()}`,
  });

export const notifyJITRequested = (requester: string, resource: string, reason: string, tenantId?: string) =>
  notify({
    type: "jit_requested",
    title: "JIT Access Requested",
    body: `${requester} requested elevated access to ${resource}.`,
    tenantId,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[JIT] Approval Needed: ${requester} -> ${resource}`,
    emailText: `A Zero-Trust JIT access request needs your approval.\n\nRequester: ${requester}\nResource: ${resource}\nReason: ${reason}\nTime: ${new Date().toUTCString()}\n\nReview in your dashboard:\n${notifyLink("/dashboard/operations")}`,
  });

export const notifyJITApproved = (requestId: string, approvedBy: string, requesterEmail?: string, tenantId?: string) =>
  notify({
    type: "jit_approved",
    title: "JIT Access Approved",
    body: `Request ${requestId} approved by ${approvedBy}.`,
    tenantId,
    emailTo: requesterEmail ? [resolveAlertEmail(), requesterEmail] : [resolveAlertEmail()],
    emailSubject: `[Tricognita] Your JIT Access Request Was Approved`,
    emailText: `Your Zero-Trust JIT access request has been approved.\n\nRequest ID: ${requestId}\nApproved By: ${approvedBy}\nTime: ${new Date().toUTCString()}\n\nYour temporary access is now active. It will expire automatically per policy.`,
  });

export const notifyJITRejected = (requestId: string, rejectedBy: string, requesterEmail?: string, tenantId?: string) =>
  notify({
    type: "jit_rejected",
    title: "JIT Access Rejected",
    body: `Request ${requestId} rejected by ${rejectedBy}.`,
    tenantId,
    emailTo: requesterEmail ? [resolveAlertEmail(), requesterEmail] : [resolveAlertEmail()],
    emailSubject: `[Tricognita] Your JIT Access Request Was Denied`,
    emailText: `Your Zero-Trust JIT access request was rejected.\n\nRequest ID: ${requestId}\nRejected By: ${rejectedBy}\nTime: ${new Date().toUTCString()}`,
  });

export const notifyHealingModeChange = (mode: string, changedBy: string, tenantId?: string) =>
  notify({
    type: "healing_mode",
    title: `Healing Mode Changed to ${mode}`,
    body: `${changedBy} updated automated remediation mode to ${mode}.`,
    tenantId,
    emailTo: [resolveAlertEmail()],
    emailSubject: `[SECURITY] ARIA Healing Mode Changed to ${mode}`,
    emailText: `The automated remediation mode in Tricognita Cloud has been changed.\n\nNew Mode: ${mode}\nChanged By: ${changedBy}\nTime: ${new Date().toUTCString()}\n\nReview your audit trail:\n${notifyLink("/dashboard/admin/audit")}`,
  });

export const notifyScanComplete = (accountId: string, findingsCount: number, criticalCount: number, tenantId?: string) =>
  notify({
    type: "scan_complete",
    title: "Cloud Scan Complete",
    body: `${findingsCount} finding${findingsCount === 1 ? "" : "s"} (${criticalCount} critical) on ${accountId}.`,
    tenantId,
    emailTo: criticalCount > 0 ? [resolveAlertEmail()] : [],
    emailSubject: `[Tricognita] Scan Complete — ${criticalCount} Critical Finding${criticalCount === 1 ? "" : "s"}`,
    emailText: `Your cloud security scan has completed.\n\nAccount: ${accountId}\nTotal Findings: ${findingsCount}\nCritical Findings: ${criticalCount}\nTime: ${new Date().toUTCString()}\n\nView results:\n${notifyLink("/dashboard/findings")}`,
  });
