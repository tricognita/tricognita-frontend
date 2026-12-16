import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import {
  checkNotificationTransport,
  clearCapturedEmails,
  getCapturedEmails,
  notifyContactForm,
  notifyCriticalFinding,
  notifyUserInvited,
  resolveNotifyTransport,
  sendPlainEmail,
} from "./notify";

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const k of Object.keys(overrides)) {
    prev[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(overrides)) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
}

test("resolveNotifyTransport and checkNotificationTransport cover provider-neutral options", () => {
  assert.equal(resolveNotifyTransport({}), "unconfigured");
  assert.equal(resolveNotifyTransport({ NOTIFY_TRANSPORT: "test-sink" }), "test-sink");
  assert.equal(resolveNotifyTransport({ NOTIFY_WEBHOOK_URL: "https://hooks.example/mail" }), "webhook");
  assert.equal(resolveNotifyTransport({ RESEND_API_KEY: "re_test_key" }), "resend");
  assert.equal(resolveNotifyTransport({ SMTP_HOST: "127.0.0.1" }), "smtp");
  assert.equal(resolveNotifyTransport({ AWS_ACCESS_KEY_ID: "ak", AWS_SECRET_ACCESS_KEY: "sk" }), "ses");

  assert.equal(checkNotificationTransport({}).configured, false);
  assert.equal(checkNotificationTransport({ NOTIFY_TRANSPORT: "test-sink" }).configured, true);
  assert.equal(checkNotificationTransport({ NOTIFY_TRANSPORT: "webhook", NOTIFY_WEBHOOK_URL: "ftp://bad" }).configured, false);
  assert.equal(checkNotificationTransport({ SMTP_HOST: "localhost", SMTP_PORT: "1025" }).configured, true);
});

test("test-sink captures invite, support, and critical finding emails to memory and JSONL without network calls", async () => {
  const dir = mkdtempSync(join(os.tmpdir(), "tricognita-notify-"));
  const sinkPath = join(dir, "sink.jsonl");
  clearCapturedEmails();
  try {
    await withEnv(
      {
        NOTIFY_TRANSPORT: "test-sink",
        NOTIFY_TEST_SINK_PATH: sinkPath,
        APP_BASE_URL: "https://pilot.tricognita.example",
        SUPPORT_EMAIL: "support@tricognita.com",
        ALERT_TO_EMAIL: "secops-alerts@tricognita.example",
        KV_REST_API_URL: undefined,
        KV_REST_API_TOKEN: undefined,
      },
      async () => {
        await notifyUserInvited("Asha", "asha@acme.example", "SECOPS", "admin@acme.example");
        await notifyContactForm("Rohan", "rohan@acme.example", "Acme India", "Need AWS scoping");
        await notifyCriticalFinding("Public S3 bucket", "arn:aws:s3:::acme-logs", "CRITICAL", 95, "tenant-1");
      },
    );

    const captured = getCapturedEmails();
    assert.equal(captured.length, 3);

    assert.deepEqual(captured[0].to, ["secops-alerts@tricognita.example", "asha@acme.example"]);
    assert.match(captured[0].text, /https:\/\/pilot\.tricognita\.example\/login/);
    assert.doesNotMatch(captured[0].text, /https:\/\/tricognita\.com\/login/);

    assert.deepEqual(captured[1].to, ["support@tricognita.com"]);
    assert.match(captured[1].subject, /Contact Inquiry/);

    assert.deepEqual(captured[2].to, ["secops-alerts@tricognita.example"]);
    assert.match(captured[2].text, /https:\/\/pilot\.tricognita\.example\/dashboard\/findings/);

    const lines = readFileSync(sinkPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { subject: string });
    assert.equal(lines.length, 3);
    assert.equal(lines[1].subject, captured[1].subject);
  } finally {
    clearCapturedEmails();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sendPlainEmail fails closed when unconfigured and delivers cleanly via local webhook sink", async () => {
  const unconfigured = await sendPlainEmail({
    from: "info@tricognita.com",
    to: ["user@acme.example"],
    subject: "Test",
    text: "Body",
    env: {},
  });
  assert.deepEqual(unconfigured, { ok: false, reason: "not_configured" });

  const received: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      received.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  try {
    const addr = server.address() as { port: number };
    const delivered = await sendPlainEmail({
      from: "info@tricognita.com",
      to: ["user@acme.example"],
      subject: "Setup link",
      text: "Activate your workspace",
      env: {
        NOTIFY_TRANSPORT: "webhook",
        NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${addr.port}/hook`,
        NOTIFY_WEBHOOK_TOKEN: "test-token",
      },
    });
    assert.deepEqual(delivered, { ok: true });
    assert.equal(received.length, 1);
    assert.equal(received[0].subject, "Setup link");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
