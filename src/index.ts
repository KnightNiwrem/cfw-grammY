import { KvAdapter } from "@grammyjs/storage-cloudflare";
import { Bot, lazySession, webhookCallback } from "grammy";
import { reminderCommands, reminderHelp } from "./commands/reminders.ts";
import type { BotContext, SessionData } from "./context.ts";
import { runScheduledJobs } from "./cron/dispatcher.ts";
import { scheduledJobs } from "./cron/registry.ts";
import type { Env } from "./env.ts";

// Cloudflare ignores this class until wrangler.toml declares it (see README).
export { ChatScheduler } from "./scheduler/chat-scheduler.ts";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      // Without a secret, grammY would accept updates from anyone.
      if (!env.WEBHOOK_SECRET) {
        throw new Error("WEBHOOK_SECRET must be set to receive updates");
      }

      // Initialize the bot with the token from environment variables
      const bot = new Bot<BotContext>(env.BOT_TOKEN);

      // Load and save per-chat state only when a handler accesses ctx.session.
      bot.use(
        lazySession({
          initial: (): SessionData => ({ language: "en" }),
          // Keep sessions separate from other data in BOT_DATA.
          prefix: "session:",
          storage: new KvAdapter<SessionData>(env.BOT_DATA),
        }),
      );

      // Only advertise reminders when their Durable Object is enabled.
      const optionalHelp = env.CHAT_SCHEDULER ? `\n${reminderHelp}` : "";

      // Set up basic bot commands
      bot.command("start", async (ctx) => {
        await ctx.reply(
          "Hello! I'm a Telegram bot running on Cloudflare Workers using grammY! 🤖\n\n" +
            "Available commands:\n" +
            "/start - Show this message\n" +
            "/ping - Ping the bot\n" +
            "/help - Show help information\n" +
            "/language [code] - View or set the chat's language preference" +
            optionalHelp,
        );
      });

      bot.command("ping", async (ctx) => {
        await ctx.reply("Pong! 🏓");
      });

      bot.command("help", async (ctx) => {
        await ctx.reply(
          "This is a simple Telegram bot built with grammY and running on Cloudflare Workers.\n\n" +
            "Commands:\n" +
            "/start - Welcome message\n" +
            "/ping - Test if the bot is responsive\n" +
            "/help - This help message\n" +
            "/language [code] - View or set the chat's language preference" +
            optionalHelp,
        );
      });

      // A small example of reading and updating persistent session data.
      bot.command("language", async (ctx) => {
        const session = await ctx.session;
        const language = ctx.match.trim();
        if (language) session.language = language;
        await ctx.reply(`Language preference: ${session.language}`);
      });

      // Example of scheduling jobs from commands, using a Durable Object.
      bot.use(reminderCommands(env));

      // Handle any text message
      bot.on("message:text", async (ctx) => {
        const text = ctx.message.text;
        await ctx.reply(`You said: "${text}"`);
      });

      // Create webhook callback for Cloudflare Workers
      const handleUpdate = webhookCallback(bot, "cloudflare-mod", {
        secretToken: env.WEBHOOK_SECRET,
      });

      // Handle the request
      return await handleUpdate(request);
    } catch (error) {
      console.error("Worker error:", error);
      return new Response("Internal Server Error", { status: 500 });
    }
  },

  // Let errors propagate so Cloudflare records the cron run as failed.
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await runScheduledJobs(controller, env, scheduledJobs);
  },
} satisfies ExportedHandler<Env>;
