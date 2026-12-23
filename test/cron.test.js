import assert from "node:assert/strict";
import { test } from "node:test";
import { unstable_readConfig } from "wrangler";
import worker from "../dist/index.js";
import { runScheduledJobs, scheduledJobs } from "../src/cron.ts";

const env = { BOT_TOKEN: "123456:test-token", CRON_CHAT_ID: "42" };

function controller(cron) {
  return { cron, scheduledTime: 0, noRetry() {} };
}

function mockTelegram(t, response) {
  return t.mock.method(globalThis, "fetch", async () =>
    Response.json(response),
  );
}

test("the daily reminder sends one message without calling getMe", async (t) => {
  const telegram = mockTelegram(t, { ok: true, result: { message_id: 1 } });

  await worker.scheduled(controller("0 9 * * *"), {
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
    worker.scheduled(controller("0 9 * * *"), env),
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
      worker.scheduled(controller("0 9 * * *"), { ...env, CRON_CHAT_ID }),
      /Scheduled jobs failed: daily-reminder/,
    );
    const [, error] = log.mock.calls.at(-1).arguments;
    assert.match(String(error), /CRON_CHAT_ID must be set/);
  }
  assert.equal(telegram.mock.callCount(), 0);
});

test("a schedule without jobs fails the scheduled run", async () => {
  await assert.rejects(
    worker.scheduled(controller("1 2 3 4 *"), env),
    /No scheduled job registered for "1 2 3 4 \*"/,
  );
});

test("jobs sharing a schedule run independently and all failures are reported", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const completed = [];
  const cron = "0 * * * *";
  const jobs = [
    {
      name: "sync-failure",
      cron,
      run() {
        throw new Error("sync error");
      },
    },
    {
      name: "async-failure",
      cron,
      async run() {
        throw new Error("async error");
      },
    },
    {
      name: "slow-success",
      cron,
      async run() {
        // Still pending when its siblings fail; the dispatcher must await it.
        await new Promise((resolve) => setTimeout(resolve, 10));
        completed.push("slow-success");
      },
    },
    {
      name: "other-schedule",
      cron: "30 * * * *",
      async run() {
        completed.push("other-schedule");
      },
    },
  ];

  await assert.rejects(
    runScheduledJobs(controller(cron), env, jobs),
    (error) => {
      assert.match(error.message, /sync-failure/);
      assert.match(error.message, /async-failure/);
      assert.doesNotMatch(error.message, /slow-success/);
      return true;
    },
  );
  assert.deepEqual(completed, ["slow-success"]);
  assert.equal(log.mock.callCount(), 2);
});

test("every cron in wrangler.toml has a registered job", () => {
  const { triggers } = unstable_readConfig({ config: "wrangler.toml" });
  const registered = scheduledJobs.map((job) => job.cron);

  for (const cron of triggers.crons ?? []) {
    assert.ok(registered.includes(cron), `No job registered for "${cron}"`);
  }
});
