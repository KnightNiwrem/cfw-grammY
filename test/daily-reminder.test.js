import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../dist/index.js";

const env = { BOT_TOKEN: "123456:test-token", CRON_CHAT_ID: "42" };
const controller = { cron: "0 9 * * *", scheduledTime: 0, noRetry() {} };

function mockTelegram(t, response) {
  return t.mock.method(globalThis, "fetch", async () =>
    Response.json(response),
  );
}

test("the daily reminder sends one message without calling getMe", async (t) => {
  const telegram = mockTelegram(t, { ok: true, result: { message_id: 1 } });

  await worker.scheduled(controller, {
    ...env,
    CRON_CHAT_ID: " 42\n",
  });

  assert.equal(telegram.mock.callCount(), 1);
  const [url, init] = telegram.mock.calls[0].arguments;
  assert.match(String(url), /\/sendMessage$/);
  const message = JSON.parse(init.body);
  assert.equal(message.chat_id, "42");
  assert.match(message.text, /daily reminder/);
});

test("Telegram API errors are logged and fail the scheduled run", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  mockTelegram(t, {
    ok: false,
    error_code: 403,
    description: "Forbidden: bot was blocked by the user",
  });

  await assert.rejects(
    worker.scheduled(controller, env),
    /Scheduled jobs failed: daily-reminder/,
  );
  assert.equal(log.mock.callCount(), 1);
  const [message, error] = log.mock.calls[0].arguments;
  assert.match(message, /"daily-reminder" failed/);
  assert.match(String(error), /bot was blocked/);
});

test("a missing or blank chat ID fails without calling Telegram", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const telegram = mockTelegram(t, { ok: true, result: {} });

  for (const CRON_CHAT_ID of [undefined, "  "]) {
    await assert.rejects(
      worker.scheduled(controller, { ...env, CRON_CHAT_ID }),
      /Scheduled jobs failed: daily-reminder/,
    );
    const [, error] = log.mock.calls.at(-1).arguments;
    assert.match(String(error), /CRON_CHAT_ID must be set/);
  }
  assert.equal(telegram.mock.callCount(), 0);
});
