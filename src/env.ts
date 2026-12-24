import type { ChatScheduler } from "./scheduler/chat-scheduler.ts";

export interface Env {
  BOT_TOKEN: string;
  BOT_DATA: KVNamespace;
  // Recommended in production. Must match the secret_token given to setWebhook.
  WEBHOOK_SECRET?: string;
  // Only needed by the example job in cron/jobs/daily-reminder.ts.
  CRON_CHAT_ID?: string;
  // Only present when the Durable Object is enabled in wrangler.toml.
  CHAT_SCHEDULER?: DurableObjectNamespace<ChatScheduler>;
}
