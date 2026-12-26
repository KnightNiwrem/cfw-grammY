import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";
import { GrammyError, HttpError } from "grammy";
import { unstable_readConfig } from "wrangler";
import {
  JobScheduler,
  MAX_JOBS_PER_ALARM,
} from "../src/scheduler/job-scheduler.ts";
import { PermanentJobError } from "../src/scheduler/job.ts";
import { jobs } from "../src/scheduler/registry.ts";
import {
  isPermanentFailure,
  MAX_ATTEMPTS,
  retryDelay,
} from "../src/scheduler/retry.ts";
import { FakeNamespace } from "./support/durable-objects.js";

const NAME = "chat";
const DAY_MS = 86_400_000;

function telegramError(error_code, parameters) {
  return new GrammyError(
    "Call failed",
    { ok: false, error_code, description: "error", parameters },
    "sendMessage",
    {},
  );
}

function schedulerClass(jobs) {
  return class extends JobScheduler {
    jobs = jobs;
  };
}

function setup(t, jobs) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const log = t.mock.method(console, "error", () => {});
  const namespace = new FakeNamespace(schedulerClass(jobs), {});
  const stub = namespace.getByName(NAME);
  return {
    log,
    namespace,
    stub,
    schedule: (type, runAt, options) =>
      stub.schedule({ type, runAt, payload: "null", ...options }),
    alarmTime: () => namespace.alarmTime(NAME),
    // Moves the clock to the next alarm and delivers it.
    async fireNext() {
      const time = namespace.alarmTime(NAME);
      if (time > Date.now()) t.mock.timers.setTime(time);
      return namespace.fireAlarm(NAME);
    },
  };
}

test("the alarm tracks the earliest pending job", async (t) => {
  const runs = [];
  const job = {
    type: "job",
    async run(payload, { id, attempt, runAt }) {
      runs.push({ payload, id, attempt, runAt });
    },
  };
  const { stub, schedule, alarmTime, fireNext } = setup(t, [job]);

  const late = Date.now() + 3000;
  const early = Date.now() + 1000;
  const middle = Date.now() + 2000;
  assert.equal((await schedule("job", late, { payload: '{"n":1}' })).id, 1);
  assert.equal(alarmTime(), late);
  await schedule("job", early, { payload: '{"n":2}' });
  assert.equal(alarmTime(), early);
  await schedule("job", middle, { payload: '{"n":3}' });
  assert.equal(alarmTime(), early);

  assert.equal(await stub.cancel("job", 2), true);
  assert.equal(await stub.cancel("job", 2), false);
  assert.equal(alarmTime(), middle);

  await fireNext();
  assert.deepEqual(runs, [
    { payload: { n: 3 }, id: 3, attempt: 1, runAt: middle },
  ]);
  assert.equal(alarmTime(), late);
  await fireNext();
  assert.equal(runs.length, 2);
  // Nothing is left, so nothing may wake the object again.
  assert.equal(alarmTime(), null);
  assert.deepEqual(await stub.list("job"), []);
});

test("an alarm without due jobs changes nothing", async (t) => {
  let runs = 0;
  const job = {
    type: "job",
    async run() {
      runs++;
    },
  };
  const { namespace, schedule, alarmTime, fireNext } = setup(t, [job]);
  await schedule("job", Date.now() + 1000);
  await fireNext();
  await schedule("job", Date.now() + 1000);

  // Alarms are delivered at least once, so repeat the one that just ran.
  const pendingAlarm = alarmTime();
  await namespace.getByName(NAME).alarm();
  assert.equal(runs, 1);
  assert.equal(alarmTime(), pendingAlarm);
});

test("waking the object keeps its jobs and does not touch the alarm", async (t) => {
  const job = { type: "job", async run() {} };
  const { namespace, schedule, alarmTime } = setup(t, [job]);
  const runAt = Date.now() + 1000;
  await schedule("job", runAt);

  namespace.evict(NAME);
  assert.equal(alarmTime(), runAt);
  assert.equal((await namespace.getByName(NAME).list("job")).length, 1);
});

test("a failing job is retried without holding up the others", async (t) => {
  const completed = [];
  const jobs = [
    {
      type: "flaky",
      async run(_payload, { attempt }) {
        if (attempt < 3) throw new Error("temporary");
        completed.push(`flaky on attempt ${attempt}`);
      },
    },
    {
      type: "sync-failure",
      run() {
        throw new PermanentJobError("pointless to retry");
      },
    },
    {
      type: "steady",
      async run() {
        completed.push("steady");
      },
    },
  ];
  const { stub, log, schedule, alarmTime, fireNext } = setup(t, jobs);
  const runAt = Date.now() + 1000;
  await schedule("flaky", runAt);
  await schedule("sync-failure", runAt);
  await schedule("steady", runAt);

  await fireNext();
  assert.deepEqual(completed, ["steady"]);
  assert.equal(log.mock.callCount(), 2);
  assert.deepEqual(await stub.list("sync-failure"), []);
  assert.equal(alarmTime(), Date.now() + retryDelay(1));

  await fireNext();
  assert.equal(alarmTime(), Date.now() + retryDelay(2));
  await fireNext();
  assert.deepEqual(completed, ["steady", "flaky on attempt 3"]);
  assert.equal(alarmTime(), null);
});

test("a job that always fails is dropped after its last attempt", async (t) => {
  let attempts = 0;
  const job = {
    type: "broken",
    async run() {
      attempts++;
      throw new Error("still broken");
    },
  };
  const { stub, log, schedule, alarmTime, fireNext } = setup(t, [job]);
  await schedule("broken", Date.now());
  for (let i = 0; i < MAX_ATTEMPTS; i++) assert.ok(await fireNext());

  assert.equal(attempts, MAX_ATTEMPTS);
  assert.equal(alarmTime(), null);
  assert.deepEqual(await stub.list("broken"), []);
  assert.match(log.mock.calls.at(-1).arguments[0], /"broken" #1 dropped/);
});

test("a job that crashes the invocation cannot strand or starve others", async (t) => {
  let crashes = 0;
  const completed = [];
  const never = new Promise(() => {});
  const jobs = [
    {
      type: "crash",
      run() {
        // The claim must survive a crash in the job's very first statement.
        assert.equal(namespace.hasUnsavedWrites(NAME), false);
        crashes++;
        return never;
      },
    },
    {
      type: "steady",
      async run() {
        completed.push(crashes);
      },
    },
  ];
  const { namespace, stub, schedule, alarmTime, fireNext } = setup(t, jobs);
  await schedule("crash", Date.now());
  await schedule("steady", Date.now());

  // Abandon each run that hangs, as if the invocation had been killed there.
  for (let i = 0; i < 20 && alarmTime() !== null; i++) {
    const before = crashes;
    const run = fireNext();
    await Promise.race([run, new Promise((resolve) => setImmediate(resolve))]);
    if (crashes > before) {
      assert.notEqual(alarmTime(), null);
      namespace.evict(NAME);
    }
  }

  assert.deepEqual(completed, [1]);
  assert.equal(crashes, MAX_ATTEMPTS);
  assert.equal(alarmTime(), null);
  assert.deepEqual(await stub.list("crash"), []);
});

test("many due jobs are spread over several alarms", async (t) => {
  const completed = [];
  const job = {
    type: "job",
    async run(payload) {
      completed.push(payload);
    },
  };
  const { schedule, alarmTime, fireNext } = setup(t, [job]);
  const total = MAX_JOBS_PER_ALARM + 2;
  for (let n = 0; n < total; n++) {
    await schedule("job", Date.now(), { payload: String(n) });
  }

  await fireNext();
  assert.equal(completed.length, MAX_JOBS_PER_ALARM);
  assert.ok(alarmTime() <= Date.now());
  await fireNext();
  assert.deepEqual(completed, [...Array(total).keys()]);
  assert.equal(alarmTime(), null);
});

test("a job can reschedule itself until it is cancelled", async (t) => {
  const attempts = [];
  let cancelDuringRun = false;
  const job = {
    type: "daily",
    async run(_payload, { id, attempt, runAt, reschedule }) {
      attempts.push(attempt);
      reschedule(runAt + DAY_MS);
      if (attempts.length === 2) throw new Error("fails after rescheduling");
      if (cancelDuringRun) await stub.cancel("daily", id);
    },
  };
  const { stub, schedule, alarmTime, fireNext } = setup(t, [job]);
  const runAt = Date.now() + 1000;
  await schedule("daily", runAt);

  await fireNext();
  assert.equal(alarmTime(), runAt + DAY_MS);
  // A failed run is retried first, and keeps the original schedule.
  await fireNext();
  assert.equal(alarmTime(), runAt + DAY_MS + retryDelay(1));
  await fireNext();
  assert.equal(alarmTime(), runAt + 2 * DAY_MS);
  assert.equal((await stub.list("daily"))[0].id, 1);

  cancelDuringRun = true;
  await fireNext();
  assert.deepEqual(attempts, [1, 1, 2, 1]);
  assert.deepEqual(await stub.list("daily"), []);
  assert.equal(alarmTime(), null);
});

test("rescheduling to a time that has passed does not cause a busy loop", async (t) => {
  let runs = 0;
  const job = {
    type: "daily",
    async run(_payload, { runAt, reschedule }) {
      runs++;
      reschedule(runAt + DAY_MS);
    },
  };
  const { stub, schedule, alarmTime, fireNext } = setup(t, [job]);
  const runAt = Date.now() + 1000;
  await schedule("daily", runAt);

  // Two and a half days late, as after an outage.
  t.mock.timers.setTime(runAt + 2.5 * DAY_MS);
  await fireNext();
  assert.equal(runs, 1);
  assert.equal(alarmTime(), Date.now() + 60_000);
  await fireNext();
  await fireNext();
  assert.equal(runs, 3);
  // Back on the original schedule, at the same time of day.
  assert.equal(alarmTime(), runAt + 3 * DAY_MS);
  assert.equal((await stub.list("daily"))[0].runAt, runAt + 3 * DAY_MS);
});

test("jobs scheduled while an alarm is running are not lost", async (t) => {
  const job = {
    type: "job",
    async run(payload) {
      if (payload === "first") await schedule("job", Date.now() + 5000);
    },
  };
  const { schedule, alarmTime, fireNext } = setup(t, [job]);
  await schedule("job", Date.now(), { payload: '"first"' });
  await fireNext();
  assert.equal(alarmTime(), Date.now() + 5000);
});

test("dedupe keys, limits, and types are checked when scheduling", async (t) => {
  const jobs = [
    { type: "limited", maxPending: 2, async run() {} },
    { type: "other", async run() {} },
  ];
  const { stub, schedule } = setup(t, jobs);
  const runAt = Date.now() + 1000;

  const first = await schedule("limited", runAt, { dedupeKey: "a" });
  await schedule("limited", runAt, { dedupeKey: "b" });
  const rejected = await schedule("limited", runAt, { dedupeKey: "c" });
  assert.deepEqual(rejected, {
    ok: false,
    reason: "limit-reached",
    maxPending: 2,
  });
  // A repeat still succeeds at the limit, and keeps the original time.
  assert.deepEqual(
    await schedule("limited", runAt + 9, { dedupeKey: "a" }),
    first,
  );
  assert.equal((await stub.list("limited")).length, 2);

  // Other types have their own keys, limits, and lists.
  assert.equal((await schedule("other", runAt, { dedupeKey: "a" })).ok, true);
  assert.equal(await stub.cancel("other", first.id), false);

  await assert.rejects(schedule("missing", runAt), /No job registered/);
  const pending = await stub.list("other");
  for (const invalid of [Number.NaN, 0, -1, Date.UTC(2200, 0), Infinity]) {
    await assert.rejects(schedule("other", invalid), /runAt must be/);
  }
  assert.deepEqual(await stub.list("other"), pending);
});

test("pending jobs survive a deploy that briefly lacks their type", async (t) => {
  const completed = [];
  const job = {
    type: "job",
    async run() {
      completed.push("job");
    },
  };
  const { namespace, schedule, fireNext } = setup(t, [job]);
  await schedule("job", Date.now());

  namespace.evict(NAME, schedulerClass([]));
  await fireNext();
  assert.deepEqual(completed, []);
  namespace.evict(NAME, schedulerClass([job]));
  await fireNext();
  assert.deepEqual(completed, ["job"]);
});

test("Telegram errors are classified and rate limits respected", () => {
  for (const code of [400, 403]) {
    assert.equal(isPermanentFailure(telegramError(code)), true, `${code}`);
  }
  for (const code of [401, 404, 429, 500, 502]) {
    assert.equal(isPermanentFailure(telegramError(code)), false, `${code}`);
  }
  assert.equal(isPermanentFailure(new HttpError("offline", null)), false);
  assert.equal(isPermanentFailure(new PermanentJobError("stop")), true);

  assert.equal(retryDelay(1, telegramError(429, { retry_after: 90 })), 90_000);
  assert.equal(
    retryDelay(3, telegramError(429, { retry_after: 1 })),
    retryDelay(3),
  );
});

test("every job in src/scheduler/jobs/ is registered", async () => {
  for (const file of globSync("src/scheduler/jobs/*.ts")) {
    const module = await import(`../src/scheduler/jobs/${basename(file)}`);
    for (const [name, value] of Object.entries(module)) {
      const isJob = value?.type && typeof value.run === "function";
      assert.ok(
        !isJob || jobs.includes(value),
        `Add ${name} from ${file} to src/scheduler/registry.ts`,
      );
    }
  }
});

test("registered jobs have unique types", () => {
  const types = jobs.map((job) => job.type);
  assert.deepEqual(types, [...new Set(types)]);
});

test("every Durable Object in wrangler.toml is exported and uses SQLite", async () => {
  const bundle = await import("../dist/index.js");
  const config = unstable_readConfig({ config: "wrangler.toml" });

  for (const binding of config.durable_objects.bindings) {
    if (binding.script_name) continue;
    const name = binding.class_name;
    assert.equal(typeof bundle[name], "function", `${name} is not exported`);
    assert.equal(config.exports[name]?.storage, "sqlite", `${name} storage`);
  }
});
