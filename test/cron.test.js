import assert from "node:assert/strict";
import { test } from "node:test";
import { unstable_readConfig } from "wrangler";
import worker from "../dist/index.js";
import { runScheduledJobs } from "../src/cron/dispatcher.ts";
import { scheduledJobs } from "../src/cron/registry.ts";

const env = { BOT_TOKEN: "123456:test-token" };

function controller(cron) {
  return { cron, scheduledTime: 0, noRetry() {} };
}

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
