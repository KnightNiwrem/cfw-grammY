import { Composer } from "grammy";
import type { BotContext } from "../context.ts";
import type { Env } from "../env.ts";
import { getChatScheduler } from "../scheduler/chat-scheduler.ts";
import { reminderJob } from "../scheduler/jobs/reminder.ts";

const MINUTE_MS = 60_000;
const UNIT_MS: Record<string, number> = {
  m: MINUTE_MS,
  h: 60 * MINUTE_MS,
  d: 24 * 60 * MINUTE_MS,
};
const MAX_DELAY_DAYS = 365;
// Leaves room for the "Reminder" prefix in Telegram's 4096-character messages.
const MAX_TEXT_LENGTH = 1000;
// Keeps a full /reminders list within one message.
const MAX_PREVIEW_LENGTH = 80;

const USAGE =
  "Usage: /remind <delay> <text>, for example /remind 10m Check the oven. " +
  "Use m for minutes, h for hours, or d for days.";
const NOT_ENABLED = "Reminders are not enabled on this bot.";

export const reminderHelp =
  "/remind <delay> <text> - Set a reminder, for example /remind 10m Tea\n" +
  "/reminders - List this chat's pending reminders\n" +
  "/cancel <id> - Cancel a reminder";

function parseReminder(input: string) {
  const match = /^(\d{1,9})([mhd])\s+(\S.*)$/is.exec(input.trim());
  if (!match) return undefined;
  const [, amount, unit, text] = match;
  return { delay: Number(amount) * UNIT_MS[unit.toLowerCase()], text };
}

function formatTime(timestamp: number): string {
  return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function preview(text: string): string {
  const characters = [...text.replace(/\s+/g, " ")];
  return characters.length > MAX_PREVIEW_LENGTH
    ? `${characters.slice(0, MAX_PREVIEW_LENGTH - 1).join("")}…`
    : characters.join("");
}

// Reminders belong to the chat: in a group, every member can see and cancel them.
export function reminderCommands(env: Env): Composer<BotContext> {
  const composer = new Composer<BotContext>();

  // Channel direct messages share one chat ID between separate private
  // conversations, so reminders there would be visible to other people.
  composer.command(["remind", "reminders", "cancel"], (ctx, next) =>
    ctx.msg.direct_messages_topic
      ? ctx.reply("Reminders are not available in channel direct messages.")
      : next(),
  );

  composer.command("remind", async (ctx) => {
    const scheduler = getChatScheduler(env, ctx.chat.id);
    if (!scheduler) return ctx.reply(NOT_ENABLED);

    const parsed = parseReminder(ctx.match);
    if (!parsed || parsed.delay === 0) return ctx.reply(USAGE);
    if (parsed.delay > MAX_DELAY_DAYS * UNIT_MS.d) {
      return ctx.reply(
        `Reminders can be at most ${MAX_DELAY_DAYS} days ahead.`,
      );
    }
    if (parsed.text.length > MAX_TEXT_LENGTH) {
      return ctx.reply(
        `Reminder text can be at most ${MAX_TEXT_LENGTH} characters.`,
      );
    }

    const result = await scheduler.schedule(reminderJob, {
      runAt: Date.now() + parsed.delay,
      payload: {
        chatId: ctx.chat.id,
        threadId: ctx.msg.is_topic_message
          ? ctx.msg.message_thread_id
          : undefined,
        text: parsed.text,
      },
      // Telegram repeats an update if the webhook fails, for example when the
      // reply below does. While this reminder is pending, dedupeKey prevents a
      // second one.
      dedupeKey: `update:${ctx.update.update_id}`,
    });
    if (!result.ok) {
      return ctx.reply(
        `This chat already has ${result.maxPending} pending reminders. ` +
          "Cancel one with /cancel <id> first.",
      );
    }
    return ctx.reply(
      `Reminder #${result.id} set for ${formatTime(result.runAt)}. ` +
        `Cancel it with /cancel ${result.id}`,
    );
  });

  composer.command("reminders", async (ctx) => {
    const scheduler = getChatScheduler(env, ctx.chat.id);
    if (!scheduler) return ctx.reply(NOT_ENABLED);

    const pending = await scheduler.list(reminderJob);
    if (pending.length === 0) return ctx.reply("No pending reminders.");
    const lines = pending.map(
      ({ id, runAt, payload }) =>
        `#${id} - ${formatTime(runAt)} - ${preview(payload.text)}`,
    );
    return ctx.reply(`Pending reminders:\n${lines.join("\n")}`);
  });

  composer.command("cancel", async (ctx) => {
    const scheduler = getChatScheduler(env, ctx.chat.id);
    if (!scheduler) return ctx.reply(NOT_ENABLED);

    const match = /^#?(\d{1,15})$/.exec(ctx.match.trim());
    if (!match) {
      return ctx.reply("Usage: /cancel <id>. Find IDs with /reminders.");
    }
    const id = Number(match[1]);
    const cancelled = await scheduler.cancel(reminderJob, id);
    return ctx.reply(
      cancelled
        ? `Reminder #${id} cancelled.`
        : `There is no pending reminder #${id}.`,
    );
  });

  return composer;
}
