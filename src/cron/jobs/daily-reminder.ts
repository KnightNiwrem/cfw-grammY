import { Api } from "grammy";
import type { ScheduledJob } from "../dispatcher.ts";

export const dailyReminder: ScheduledJob = {
  name: "daily-reminder",
  cron: "0 9 * * *",
  async run(_controller, env) {
    const chatId = env.CRON_CHAT_ID?.trim();
    if (!chatId) {
      throw new Error("CRON_CHAT_ID must be set to send the daily reminder");
    }
    // There is no incoming update to handle, so a full Bot (and its getMe call)
    // is unnecessary. Api provides the same methods as bot.api.
    const api = new Api(env.BOT_TOKEN);
    await api.sendMessage(chatId, "⏰ This is your daily reminder!");
  },
};
