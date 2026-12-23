export interface Env {
  BOT_TOKEN: string;
  BOT_DATA: KVNamespace;
  // Only needed by the example scheduled job in cron.ts.
  CRON_CHAT_ID?: string;
}
