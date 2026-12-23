import { Api } from "grammy";
import type { Env } from "./env";

type ScheduledJob = (
  controller: ScheduledController,
  env: Env,
) => Promise<unknown>;

// Maps cron expressions (UTC) to jobs. A job runs only when the exact same
// expression is also listed under triggers.crons in wrangler.toml.
const jobs = new Map<string, ScheduledJob>([["0 9 * * *", sendDailyReminder]]);

export async function runScheduledJob(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const job = jobs.get(controller.cron);
  if (!job) {
    throw new Error(`No scheduled job registered for "${controller.cron}"`);
  }
  await job(controller, env);
}

async function sendDailyReminder(
  _controller: ScheduledController,
  env: Env,
): Promise<void> {
  if (!env.CRON_CHAT_ID) {
    throw new Error("CRON_CHAT_ID must be set to send the daily reminder");
  }
  // There is no incoming update to handle, so a full Bot (and its getMe call)
  // is unnecessary. Api provides the same methods as bot.api.
  const api = new Api(env.BOT_TOKEN);
  await api.sendMessage(env.CRON_CHAT_ID, "⏰ This is your daily reminder!");
}
