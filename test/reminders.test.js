import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { ChatScheduler } from "../dist/index.js";
import { FakeNamespace } from "./support/durable-objects.js";

const MINUTE_MS = 60_000;
const NOW = Date.UTC(2030, 0, 1, 9);
const botInfo = {
  id: 123456,
  is_bot: true,
  first_name: "Test Bot",
  username: "test_bot",
};

// Sends commands through the webhook and records the bot's messages.
function setup(t, { enabled = true } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const log = t.mock.method(console, "error", () => {});
  const sent = [];
  const errors = []; // Responses for the next sendMessage calls.
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const method = String(input).split("/").pop();
    if (method === "getMe") return Response.json({ ok: true, result: botInfo });
    assert.equal(method, "sendMessage");
    sent.push(JSON.parse(init.body));
    const error = errors.shift();
    return Response.json(
      error
        ? { ok: false, description: "error", ...error }
        : { ok: true, result: {} },
    );
  });

  const env = {
    BOT_TOKEN: "123456:test-token",
    WEBHOOK_SECRET: "test-secret",
    BOT_DATA: {},
  };
  const namespace = new FakeNamespace(ChatScheduler, env);
  if (enabled) env.CHAT_SCHEDULER = namespace;

  let lastUpdateId = 0;
  return {
    sent,
    errors,
    log,
    namespace,
    async send(text, { chatId = 42, updateId, ...extra } = {}) {
      lastUpdateId = updateId ?? lastUpdateId + 1;
      const message = {
        message_id: 1,
        date: 0,
        chat: { id: chatId, type: "private" },
        from: { id: 7, is_bot: false, first_name: "Test" },
        text,
        entities: [
          { type: "bot_command", offset: 0, length: text.split(" ")[0].length },
        ],
        ...extra,
      };
      const response = await worker.fetch(
        new Request("https://worker.example/", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET,
          },
          body: JSON.stringify({ update_id: lastUpdateId, message }),
        }),
        env,
      );
      return { status: response.status, reply: sent.at(-1)?.text };
    },
  };
}

test("reminders can be scheduled, listed, cancelled, and delivered", async (t) => {
  const { sent, namespace, send } = setup(t);

  assert.match((await send("/help")).reply, /\/remind <delay> <text>/);
  assert.match(
    (await send("/remind 10m Check the oven")).reply,
    /^Reminder #1 set for 2030-01-01 09:10 UTC/,
  );
  await send("/remind 2H Call\nhome");
  await send("/remind 1d Other chat", { chatId: 99 });
  assert.equal(
    (await send("/reminders")).reply,
    "Pending reminders:\n" +
      "#1 - 2030-01-01 09:10 UTC - Check the oven\n" +
      "#2 - 2030-01-01 11:00 UTC - Call home",
  );

  assert.match((await send("/cancel 2")).reply, /^Reminder #2 cancelled/);
  assert.match((await send("/cancel 2")).reply, /no pending reminder #2/);
  assert.deepEqual(namespace.names(), ["42", "99"]);

  const count = sent.length;
  t.mock.timers.setTime(NOW + 10 * MINUTE_MS);
  assert.equal(await namespace.fireAlarm("42"), true);
  assert.equal(await namespace.fireAlarm("99"), false);
  assert.deepEqual(sent.slice(count), [
    { chat_id: 42, text: "⏰ Reminder: Check the oven" },
  ]);
  assert.equal(namespace.alarmTime("42"), null);
  assert.equal((await send("/reminders")).reply, "No pending reminders.");
});

test("reminder commands explain when the Durable Object is not enabled", async (t) => {
  const { send } = setup(t, { enabled: false });

  for (const command of ["/remind 10m Tea", "/reminders", "/cancel 1"]) {
    const { status, reply } = await send(command);
    assert.equal(status, 200);
    assert.match(reply, /not enabled/);
  }
  assert.doesNotMatch((await send("/help")).reply, /\/remind/);
  assert.doesNotMatch((await send("/start")).reply, /\/remind/);
});

test("invalid reminder commands are rejected without scheduling", async (t) => {
  const { namespace, send } = setup(t);

  for (const input of [
    "",
    " 10m",
    " soon Tea",
    " 0m Tea",
    " -5m Tea",
    " 5s Tea",
  ]) {
    assert.match((await send(`/remind${input}`)).reply, /^Usage: \/remind/);
  }
  assert.match((await send("/remind 366d Tea")).reply, /at most 365 days/);
  assert.match(
    (await send(`/remind 1m ${"x".repeat(1001)}`)).reply,
    /at most 1000 characters/,
  );
  assert.match((await send("/cancel one")).reply, /^Usage: \/cancel/);
  assert.equal(namespace.alarmTime("42"), null);
});

test("reminders are refused where private conversations share a chat ID", async (t) => {
  const { namespace, send } = setup(t);
  for (const command of ["/remind 10m Tea", "/reminders", "/cancel 1"]) {
    const { reply } = await send(command, {
      chatId: -100,
      direct_messages_topic: { topic_id: 8 },
    });
    assert.match(reply, /not available in channel direct messages/);
  }
  assert.deepEqual(namespace.names(), []);
});

test("an update that Telegram repeats creates only one reminder", async (t) => {
  const { errors, send } = setup(t);
  errors.push({ error_code: 500 });
  const failed = await send("/remind 10m Tea", { updateId: 5 });
  assert.equal(failed.status, 500);

  const repeated = await send("/remind 10m Tea", { updateId: 5 });
  assert.equal(repeated.status, 200);
  assert.match(repeated.reply, /^Reminder #1 set/);
  assert.equal((await send("/reminders")).reply.match(/Tea/g).length, 1);
});

test("a full list of long reminders still fits in one message", async (t) => {
  const { send } = setup(t);
  for (let i = 0; i < 20; i++) await send(`/remind 1d ${"🎉".repeat(500)}`);

  assert.match(
    (await send("/remind 1d One more")).reply,
    /already has 20 pending reminders/,
  );
  const { reply } = await send("/reminders");
  assert.equal(reply.split("\n").length, 21);
  assert.ok(reply.length <= 4096, `${reply.length} characters`);
});

test("reminders follow their topic and a group's upgraded chat ID", async (t) => {
  const { sent, errors, namespace, send } = setup(t);
  await send("/remind 1m Tea", {
    chatId: -5,
    is_topic_message: true,
    message_thread_id: 3,
  });

  errors.push({ error_code: 400, parameters: { migrate_to_chat_id: -1005 } });
  t.mock.timers.setTime(NOW + MINUTE_MS);
  await namespace.fireAlarm("-5");
  const text = "⏰ Reminder: Tea";
  assert.deepEqual(sent.slice(-2), [
    { chat_id: -5, message_thread_id: 3, text },
    { chat_id: -1005, message_thread_id: 3, text },
  ]);
  assert.equal(namespace.alarmTime("-5"), null);
});

test("blocked chats are dropped and rate-limited ones are retried", async (t) => {
  const { sent, errors, log, namespace, send } = setup(t);
  await send("/remind 1m Blocked", { chatId: 1 });
  await send("/remind 1m Busy", { chatId: 2 });
  t.mock.timers.setTime(NOW + MINUTE_MS);

  errors.push({ error_code: 403 });
  await namespace.fireAlarm("1");
  assert.equal(namespace.alarmTime("1"), null);
  assert.match(log.mock.calls.at(-1).arguments[0], /"reminder" #1 dropped/);

  errors.push({ error_code: 429, parameters: { retry_after: 30 } });
  await namespace.fireAlarm("2");
  assert.equal(namespace.alarmTime("2"), Date.now() + 30_000);

  t.mock.timers.setTime(namespace.alarmTime("2"));
  await namespace.fireAlarm("2");
  assert.equal(sent.at(-1).text, "⏰ Reminder: Busy");
  assert.equal(namespace.alarmTime("2"), null);
});
