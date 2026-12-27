import { apiDelete, apiGet } from "./client";

/** Where the signed-in person is signed in (GET /api/sessions), and ending those sessions. */

export interface ActiveSession {
  id: string;
  current: boolean;
  device: string;
  ip: string;
  signedInAt: string;
  lastActiveAt: string;
}

export const SESSIONS_PATH = "/api/sessions";

/** Browser sessions are "s_" and a hash; a command line or API sign-in has the id of its token. */
export const isSessionId = (id: string): boolean => /^[A-Za-z0-9_-]{8,128}$/.test(id);

const BROWSERS: Array<[RegExp, string]> = [[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Safari\//, "Safari"]];
const SYSTEMS: Array<[RegExp, string]> = [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Macintosh|Mac OS X/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]];

/** A user agent in words. What cannot be recognised is shown as it was sent, never guessed. */
export function describeDevice(ua: string): string {
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? (ua.trim().slice(0, 60) || "Unknown device");
}

export function parseSessions(body: unknown): ActiveSession[] {
  const rows = (body as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(rows)) throw new Error("The list of sessions could not be read.");
  return rows.map((r: Record<string, unknown>) => {
    const text = (k: string) => (typeof r?.[k] === "string" ? (r[k] as string) : "");
    if (!isSessionId(text("session_id"))) throw new Error("The list of sessions could not be read.");
    return {
      id: text("session_id"), current: r.current === true, device: describeDevice(text("ua")), ip: text("ip"),
      signedInAt: text("issued_at"), lastActiveAt: text("last_seen"),
    };
  });
}

export async function fetchSessions(path: string): Promise<ActiveSession[]> {
  return parseSessions(await apiGet<unknown>(path, "Your sessions"));
}

export const endSession = (id: string) => apiDelete<unknown>(`${SESSIONS_PATH}/${encodeURIComponent(id)}`, "end this session");
export const endOtherSessions = () => apiDelete<unknown>(SESSIONS_PATH, "end your other sessions");
