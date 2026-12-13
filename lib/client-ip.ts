/**
 * lib/client-ip.ts — which address a request came from, and how far to believe it.
 *
 * Rate-limit buckets, the stored refresh-token record and the audit trail all key on the client address, so a caller
 * who can choose it can dodge a per-address cap, lock a victim address out, or write a forged address into the audit
 * chain. Headers are therefore honoured only when the request provably came through a proxy we run:
 *
 *   1. BFF_EDGE_SECRET is set (16+ characters) and the request carries a matching X-Cloudflare-Secret (a Cloudflare
 *      Transform Rule adds it on our zone; the same pattern the Go API uses with CLOUDFLARE_SHARED_SECRET):
 *      CF-Connecting-IP is trusted.
 *   2. Otherwise, on Vercel (VERCEL=1), the platform headers X-Vercel-Forwarded-For then X-Real-IP, which Vercel sets
 *      itself. ASSUMPTION, not verified here: Vercel overwrites client-sent values; behind Cloudflare these carry a
 *      Cloudflare edge address, so users share buckets until path 1 is configured.
 *   3. Otherwise "unattributed": one shared bucket. CF-Connecting-IP and X-Forwarded-For sent by an untrusted caller
 *      are ignored; X-Forwarded-For is never used (any hop can append to it).
 *
 * Every candidate must be a literal IPv4/IPv6 address; anything else is ignored, so a caller cannot invent limiter
 * keys, grow the key space with long strings, or forge another bucket's name. Addresses are canonicalised so one
 * host cannot hold two buckets (IPv6 spelling, IPv4-mapped form). Dependency-free and Edge-safe.
 */

export type IpSource = "cloudflare" | "platform" | "unattributed";
export const UNATTRIBUTED = "unattributed";
const MIN_SECRET_LENGTH = 16;

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);

function groupsFromIpv4(v4: string): [number, number] {
  const p = v4.split(".").map(Number);
  return [(p[0] << 8) | p[1], (p[2] << 8) | p[3]];
}

/** The canonical text of a literal IP address, or null when the string is not exactly one. */
export function parseLiteralIp(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.length === 0 || s.length > 45) return null;
  if (IPV4.test(s)) return s;
  if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(":")) return null;

  // IPv6, optionally with an embedded IPv4 tail (the last group written as a.b.c.d, worth two groups).
  let text = s;
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  const lastToken = s.slice(lastColon + 1);
  if (lastToken.includes(".")) {
    if (!IPV4.test(lastToken)) return null;
    tail = groupsFromIpv4(lastToken);
    text = s.slice(0, lastColon + 1);
    if (!text.endsWith("::")) text = text.slice(0, -1); // "a:b:" -> "a:b"; "a::" keeps its compression
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (t: string): number[] | null => {
    if (t === "") return [];
    const out: number[] = [];
    for (const g of t.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = toGroups(halves[0]);
  const right = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!left || !right) return null;
  let groups: number[];
  if (halves.length === 2) {
    const used = left.length + right.length + tail.length;
    if (used > 7) return null; // "::" stands for at least one zero group
    groups = [...left, ...new Array(8 - used).fill(0), ...right, ...tail];
  } else {
    groups = [...left, ...tail];
  }
  if (groups.length !== 8) return null;

  // ::ffff:a.b.c.d is the IPv4 host a.b.c.d.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return groups.map((g) => g.toString(16)).join(":");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type HeaderSource = { get(name: string): string | null };
type Env = Record<string, string | undefined>;

export function resolveClientIp(headers: HeaderSource, env: Env = process.env): { ip: string; source: IpSource } {
  const secret = env.BFF_EDGE_SECRET ?? "";
  const given = headers.get("x-cloudflare-secret") ?? "";
  if (secret.length >= MIN_SECRET_LENGTH && given.length > 0 && constantTimeEqual(secret, given)) {
    const ip = parseLiteralIp(headers.get("cf-connecting-ip"));
    if (ip) return { ip, source: "cloudflare" };
  }
  if (env.VERCEL === "1") {
    for (const name of ["x-vercel-forwarded-for", "x-real-ip"]) {
      const ip = parseLiteralIp(headers.get(name));
      if (ip) return { ip, source: "platform" };
    }
  }
  return { ip: UNATTRIBUTED, source: "unattributed" };
}
