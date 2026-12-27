/**
 * Refusals from the identity service that a person can act on: a clear 403 with plain words, never a 500 or a 503.
 * No imports on purpose: used by the browser (login page), the routes and the audit step alike.
 */
export const REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  tenant_suspended: "This organisation's access is suspended. Contact your administrator or Tricognita support.",
  plan_limit_reached: "Your plan's user limit is reached. Deactivate a user, or contact Tricognita support to raise the limit.",
};

/** The 403 for one of the codes above; null for any other code. */
export function refusalResponse(code: string, requestId = ""): Response | null {
  if (!Object.hasOwn(REFUSAL_MESSAGES, code)) return null;
  return Response.json({ error: code, message: REFUSAL_MESSAGES[code] }, { status: 403, headers: requestId ? { "X-Request-ID": requestId } : undefined });
}

/** Wraps a route handler: an identity call that threw one of the codes above answers with its 403. */
export function withRefusals<A extends unknown[]>(handler: (...args: A) => Promise<Response>): (...args: A) => Promise<Response> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (err) {
      const refused = err instanceof Error ? refusalResponse(err.message) : null;
      if (refused) return refused;
      throw err;
    }
  };
}
