import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveAppBaseUrl, deliverInvitation, type SendEmail } from "./invitation";

const input = { name: "Ada", email: "ada@example.test", role: "VIEWER", invitedBy: "root@example.test" };
const ok: SendEmail = async () => ({ ok: true });

test("APP_BASE_URL: missing, invalid and unsafe values fail closed; https origins are accepted", () => {
  assert.deepEqual(resolveAppBaseUrl({}), { ok: false, reason: "app_base_url_missing" });
  assert.deepEqual(resolveAppBaseUrl({ APP_BASE_URL: "  " }), { ok: false, reason: "app_base_url_missing" });
  for (const bad of ["not a url", "ftp://x.test", "http://staging.example.test", "https://u:p@x.test", "https://x.test/path", "https://x.test/?a=1", "https://x.test/#f"]) {
    assert.deepEqual(resolveAppBaseUrl({ APP_BASE_URL: bad, NODE_ENV: "production" }), { ok: false, reason: "app_base_url_invalid" }, bad);
  }
  assert.deepEqual(resolveAppBaseUrl({ APP_BASE_URL: "https://staging.tricognita.com/" }), { ok: true, url: "https://staging.tricognita.com" });
  assert.deepEqual(resolveAppBaseUrl({ APP_BASE_URL: "http://localhost:3000", NODE_ENV: "development" }), { ok: true, url: "http://localhost:3000" });
  assert.equal(resolveAppBaseUrl({ APP_BASE_URL: "http://localhost:3000", NODE_ENV: "production" }).ok, false, "http is never accepted in production");
});

test("with no APP_BASE_URL nothing is sent and the state is not_configured", async () => {
  let sent = 0;
  const r = await deliverInvitation(input, { env: {}, send: async () => { sent++; return { ok: true }; } });
  assert.deepEqual(r, { status: "not_configured", reason: "app_base_url_missing" });
  assert.equal(sent, 0, "a link to an unknown host must never be mailed");
});

test("the message links to the configured environment, not the production host", async () => {
  let text = ""; let to: string[] = [];
  const r = await deliverInvitation(input, { env: { APP_BASE_URL: "https://staging.tricognita.com" }, send: async (o) => { text = o.text; to = o.to; return { ok: true }; } });
  assert.deepEqual(r, { status: "sent", link: "https://staging.tricognita.com/login" });
  assert.ok(text.includes("https://staging.tricognita.com/login"));
  assert.ok(!text.includes("https://tricognita.com/login"), "the production host must not appear in a staging invitation");
  assert.deepEqual(to, [input.email]);
});

test("delivery failures are explicit, carry a closed reason code and still return the link; provider text never leaks", async () => {
  const env = { APP_BASE_URL: "https://staging.tricognita.com" };
  const failed = await deliverInvitation(input, { env, send: async () => ({ ok: false, reason: "send_failed" }) });
  assert.deepEqual(failed, { status: "failed", reason: "email_send_failed", link: "https://staging.tricognita.com/login" });
  const noMail = await deliverInvitation(input, { env, send: async () => ({ ok: false, reason: "not_configured" }) });
  assert.deepEqual(noMail, { status: "not_configured", reason: "email_not_configured", link: "https://staging.tricognita.com/login" });
  const threw = await deliverInvitation(input, { env, send: async () => { throw new Error("AccessDenied: arn:aws:iam::123456789012:user/x"); } });
  assert.deepEqual(threw, { status: "failed", reason: "email_send_failed", link: "https://staging.tricognita.com/login" });
  assert.ok(!JSON.stringify(threw).includes("arn:aws"));
});

test("deliverInvitation points to /setup-password?token=... when a setupToken is provided", async () => {
  let bodyText = "";
  let sentTo: string[] = [];
  const r = await deliverInvitation(
    { name: "Priya", email: "priya@customer.test", role: "ADMIN", invitedBy: "platform@tricognita.com", setupToken: "tok+abc/123=" },
    {
      env: { APP_BASE_URL: "https://app.tricognita.test" },
      send: async (o) => {
        bodyText = o.text;
        sentTo = o.to;
        return { ok: true };
      },
    },
  );
  assert.equal(r.status, "sent");
  assert.equal(r.link, "https://app.tricognita.test/setup-password?token=tok%2Babc%2F123%3D");
  assert.deepEqual(sentTo, ["priya@customer.test"]);
  assert.ok(bodyText.includes(r.link));
  assert.ok(!bodyText.includes("/login"));
});
