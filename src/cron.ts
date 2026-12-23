import { Api } from "grammy";
import type { Env } from "./env";

export interface ScheduledJob {
  // Identifies the job in logs.
  name: string;
  // UTC schedule. It must exactly match an entry in triggers.crons in
  // wrangler.toml. Several jobs can share one schedule.
  cron: string;
  run: (controller: ScheduledController, env: Env) => Promise<unknown>;
}

export const scheduledJobs: ScheduledJob[] = [
  { name: "daily-reminder", cron: "0 9 * * *", run: sendDailyReminder },
];

export async function runScheduledJobs(
  controller: ScheduledController,
  env: Env,
  jobs: ScheduledJob[] = scheduledJobs,
): Promise<void> {
  const matchingJobs = jobs.filter((job) => job.cron === controller.cron);
  if (matchingJobs.length === 0) {
    throw new Error(`No scheduled job registered for "${controller.cron}"`);
  }

  // Run every job to completion, even if another one fails.
  const failedJobs: string[] = [];
  await Promise.all(
    matchingJobs.map(async (job) => {
      try {
        await job.run(controller, env);
      } catch (error) {
        console.error(`Scheduled job "${job.name}" failed:`, error);
        failedJobs.push(job.name);
      }
    }),
  );

  // Throw so Cloudflare records the cron run as failed.
  if (failedJobs.length > 0) {
    throw new Error(`Scheduled jobs failed: ${failedJobs.join(", ")}`);
  }
}

async function sendDailyReminder(
  _controller: ScheduledController,
  env: Env,
): Promise<void> {
  const chatId = env.CRON_CHAT_ID?.trim();
  if (!chatId) {
    throw new Error("CRON_CHAT_ID must be set to send the daily reminder");
  }
  // There is no incoming update to handle, so a full Bot (and its getMe call)
  // is unnecessary. Api provides the same methods as bot.api.
  const api = new Api(env.BOT_TOKEN);
  await api.sendMessage(chatId, "⏰ This is your daily reminder!");
}
