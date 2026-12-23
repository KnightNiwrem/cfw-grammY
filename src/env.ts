export interface Env {
  BOT_TOKEN: string;
  BOT_DATA: KVNamespace;
  // Only needed by the example job in cron/jobs/daily-reminder.ts.
  CRON_CHAT_ID?: string;
}
