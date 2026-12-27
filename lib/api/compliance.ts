import { ApiError, apiGet } from "./client";

/**
 * The latest score per framework (GET /api/compliance/score). The API counts check results, one per check and
 * resource, not controls. The score covers only the results that were decided; the rest are "not assessed".
 */
export interface FrameworkScore {
  framework: string;
  /** null: nothing was assessed. It is never shown as 0. */
  score: number | null;
  passing: number;
  failing: number;
  notAssessed: number;
  asOf: string;
}

const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** null when the answer is not the agreed shape: an unreadable score is an error, not a number. */
export function toFrameworkScores(body: unknown): FrameworkScore[] | null {
  const rows = (body as { compliance?: unknown } | null)?.compliance;
  if (!Array.isArray(rows)) return null;
  const out: FrameworkScore[] = [];
  for (const row of rows as unknown[]) {
    const r = (row ?? {}) as Record<string, unknown>;
    const { framework, score, controls_passing: passing, controls_failing: failing, controls_unassessed: notAssessed, computed_at: asOf } = r;
    if (typeof framework !== "string" || !framework || !count(passing) || !count(failing) || !count(notAssessed)) return null;
    if (typeof asOf !== "string" || Number.isNaN(Date.parse(asOf))) return null;
    if (score !== null && (typeof score !== "number" || !(score >= 0 && score <= 100))) return null;
    if (score === null && passing + failing > 0) return null;
    out.push({ framework, score: passing + failing === 0 ? null : score, passing, failing, notAssessed, asOf });
  }
  return out.sort((a, b) => a.framework.localeCompare(b.framework));
}

/** Rounded down, and a framework with a failure never reads 100%, even when the API rounded it up. */
export const scoreLabel = (s: FrameworkScore): string =>
  s.score === null ? "Not assessed" : `${Math.min(Math.floor(s.score), s.failing > 0 ? 99 : 100)}%`;

export async function fetchFrameworkScores(): Promise<FrameworkScore[]> {
  const scores = toFrameworkScores(await apiGet<unknown>("/api/compliance/score", "framework scores"));
  if (!scores) throw new ApiError(502, "framework scores could not be loaded: the answer could not be read");
  return scores;
}
