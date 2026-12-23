import assert from "node:assert/strict";
import { test } from "node:test";
import { unstable_readConfig } from "wrangler";
import worker from "../dist/index.js";

const env = { BOT_TOKEN: "123456:test-token", CRON_CHAT_ID: "42" };

function runCron(cron, bindings = env) {
  return worker.scheduled({ cron, scheduledTime: 0, noRetry() {} }, bindings);
}

function mockTelegram(t, response) {
  return t.mock.method(globalThis, "fetch", async () =>
    Response.json(response),
  );
}

test("the daily reminder sends one message without calling getMe", async (t) => {
  const telegram = mockTelegram(t, { ok: true, result: { message_id: 1 } });

  await runCron("0 9 * * *");

  assert.equal(telegram.mock.callCount(), 1);
  const [url, init] = telegram.mock.calls[0].arguments;
  assert.match(String(url), /\/sendMessage$/);
  const message = JSON.parse(init.body);
  assert.equal(message.chat_id, "42");
  assert.match(message.text, /daily reminder/);
});

test("Telegram API errors fail the scheduled run", async (t) => {
  mockTelegram(t, {
    ok: false,
    error_code: 403,
    description: "Forbidden: bot was blocked by the user",
  });

  await assert.rejects(runCron("0 9 * * *"), /bot was blocked/);
});

test("missing chat configuration and unknown schedules fail without calling Telegram", async (t) => {
  const telegram = mockTelegram(t, { ok: true, result: {} });

  await assert.rejects(
    runCron("0 9 * * *", { ...env, CRON_CHAT_ID: undefined }),
    /CRON_CHAT_ID must be set/,
  );
  await assert.rejects(
    runCron("1 2 3 4 *"),
    /No scheduled job registered for "1 2 3 4 \*"/,
  );
  assert.equal(telegram.mock.callCount(), 0);
});

test("every cron in wrangler.toml has a registered job", async (t) => {
  mockTelegram(t, { ok: true, result: {} });
  const { triggers } = unstable_readConfig({ config: "wrangler.toml" });

  for (const cron of triggers.crons ?? []) {
    // Jobs may fail for lack of real bindings; only a missing job matters here.
    await runCron(cron).catch((error) => {
      assert.doesNotMatch(String(error), /No scheduled job registered/);
    });
  }
});
