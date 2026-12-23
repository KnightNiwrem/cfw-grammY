# cfw-grammY

A Telegram bot running on Cloudflare Workers using the grammY library.

## Features

- ✨ Built with [grammY](https://grammy.dev/) - The Telegram Bot Framework
- 🚀 Deployed on [Cloudflare Workers](https://workers.cloudflare.com/) for edge computing
- 📦 TypeScript support with proper type definitions
- 🔧 Easy configuration with Wrangler
- 💾 Typed per-chat sessions backed by Cloudflare KV using [grammY's storage adapter](https://github.com/grammyjs/storages)
- ⏰ Optional scheduled jobs using [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Getting Started

### Prerequisites

- Node.js 24.22.1+ within 24.x, or Node.js 26.12.1 or newer. Node.js 24.22.1 is pinned in `.nvmrc`; run `nvm install` then `nvm use` if you use nvm.
- A Telegram Bot Token (get one from [@BotFather](https://t.me/BotFather))
- A Cloudflare account

### Installation

1. Clone this repository:
```bash
git clone https://github.com/KnightNiwrem/cfw-grammY.git
cd cfw-grammY
```

2. Install dependencies:
```bash
npm ci
```

3. Configure your local bot token:
```bash
cp .dev.vars.example .dev.vars
```

Edit `.dev.vars` and replace the placeholder with your Telegram bot token. This file is ignored by Git. Use a separate bot for development to avoid interfering with your production webhook.

4. Generate Worker types for your editor:
```bash
npm run cf-typegen
```

Types are generated from your Wrangler configuration and compatibility date. Regenerate them after changing bindings or compatibility settings. The generated file is ignored by Git; `typecheck` also regenerates it automatically.

### Development

Run the development server:

```bash
npm run dev
```

Wrangler builds directly from `src/index.ts`, so no separate build is needed. The local endpoint is `http://localhost:8787`. Telegram requires a publicly reachable HTTPS webhook; use an HTTPS tunnel to forward requests to your local endpoint when testing with Telegram.

Run the project checks or create a deployment bundle without publishing it:

```bash
npm run fmt:check
npm run lint
npm run typecheck
npm run build
npm test
```

`build` checks types and writes the bundle to `dist/`. The tests exercise the bundled Worker with mocked Telegram API responses and do not require real credentials.

Run `npm run fmt` to apply formatting. GitHub Actions runs formatting, lint, type checks, and tests on pull requests and pushes to `main` or `master`, using the Node.js version in `.nvmrc`.

`wrangler dev` uses local KV storage for the `BOT_DATA` binding, so you can develop before creating a remote namespace. Local data is kept under `.wrangler/` and is separate from production data. The webhook tests use an in-memory KV mock to check session persistence and isolation between chats.

### Deployment

Choose your Worker name in `wrangler.toml`, sign in to Cloudflare, and create a KV namespace for your bot's sessions:

```bash
npx wrangler login
npx wrangler kv namespace create BOT_DATA
```

Replace `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` in `wrangler.toml` with the namespace ID returned by that command. If you already have a namespace, use its ID instead. Keep the binding name `BOT_DATA` so it matches `env.BOT_DATA` in the Worker. See [Cloudflare's KV setup guide](https://developers.cloudflare.com/kv/get-started/).

Store your production bot token as a secret:

```bash
npx wrangler secret put BOT_TOKEN
```

Then deploy to Cloudflare Workers:

```bash
npm run deploy
```

Wrangler bundles the TypeScript source during deployment and connects `BOT_DATA` to your configured KV namespace.

### Setting up the Webhook

After deployment, set up the webhook for your bot:

```bash
curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url": "https://your-worker.your-subdomain.workers.dev"}'
```

## Bot Commands

- `/start` - Welcome message and available commands
- `/ping` - Test if the bot is responsive
- `/help` - Show help information
- `/language [code]` - View or save a language preference for this chat, for example `/language de`

The bot also echoes back any text messages sent to it.

## Building on the session template

`SessionData` in `src/index.ts` defines your per-chat state. Extend it with fields your bot needs and provide their defaults in `lazySession({ initial: ... })`. In a handler, use `const session = await ctx.session`, then read or modify its fields. grammY loads and saves the data through `KvAdapter` and `env.BOT_DATA`; each chat's session is stored under `session:<chatId>`. Handlers that never access `ctx.session` perform no session reads or writes.

The `prefix` option in `lazySession` sets the `session:` part, which keeps sessions separate from other data in `BOT_DATA`. Choose it before launch: changing it later makes the bot start fresh sessions, because existing ones stay under their old keys.

The `/language` command demonstrates a preference that survives separate webhook requests. It stores a preference only; add your own translation logic when building your bot.

KV is [eventually consistent](https://developers.cloudflare.com/kv/concepts/how-kv-works/) and [limits writes to the same key to once per second](https://developers.cloudflare.com/kv/platform/limits/). This scaffold suits low-frequency preferences; session updates are not atomic, so account for these limits when adding frequently changing or concurrent state.

## Scheduled jobs

The same Worker can run jobs on a schedule through its `scheduled` handler. Each job has its own file in `src/cron/jobs/`, separate from the webhook bot. **No schedule is active by default**, because Cron Triggers count towards an account-wide limit.

### Enable the example

The example sends a daily reminder to one chat at 09:00 UTC.

1. Set the schedule in `wrangler.toml`:

   ```toml
   [triggers]
   crons = ["0 9 * * *"]
   ```

2. Store the ID of the chat that should receive the reminder:

   ```bash
   npx wrangler secret put CRON_CHAT_ID
   ```

   In a private chat, the chat ID is the user's ID. The user must have started the bot first; for groups, add the bot to the group.

3. Run `npm run deploy`. New and changed triggers can take up to 15 minutes to propagate, and runs due before then can be missed.

### Test locally

`wrangler dev` does not fire Cron Triggers automatically. Set `CRON_CHAT_ID` in `.dev.vars`, run `npm run dev`, then trigger a job yourself, writing each space in the expression as `+`:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=0+9+*+*+*"
```

This works even while `crons` is empty. It calls the real Telegram API with your development bot. The response is `ok` or `exception`, and errors appear in the `wrangler dev` output. `npm test` covers the scheduled handler with mocked Telegram responses.

### Add, change, or remove a job

1. Create a file in `src/cron/jobs/` that exports the job, with a `name` for the logs and a `cron` expression:

   ```ts
   // src/cron/jobs/daily-cleanup.ts
   import type { ScheduledJob } from "../dispatcher.ts";

   export const dailyCleanup: ScheduledJob = {
     name: "daily-cleanup",
     cron: "0 9 * * *",
     async run(controller, env) {
       // Replace with your own work.
       const ranAt = new Date(controller.scheduledTime).toISOString();
       await env.BOT_DATA.put("cron:daily-cleanup:last-run", ranAt);
     },
   };
   ```

2. Import it in `src/cron/registry.ts` and add it to the list:

   ```ts
   import type { ScheduledJob } from "./dispatcher.ts";
   import { dailyCleanup } from "./jobs/daily-cleanup.ts";
   import { dailyReminder } from "./jobs/daily-reminder.ts";

   export const scheduledJobs: ScheduledJob[] = [dailyReminder, dailyCleanup];
   ```

3. Add the identical expression, including spacing, to `crons` in `wrangler.toml`. `npm test` fails if a configured expression has no job.

Include the `.ts` extension when importing project files. The tests load these files directly in Node.js, which requires it.

Several jobs can share a schedule while using only one Cron Trigger. Give them the same `cron`, as in the example above, and list that expression once in `wrangler.toml`.

Jobs on the same schedule start together, in no guaranteed order. If one throws, the others still finish. They share the CPU and subrequest limits of a single run, though, so exceeding those can stop all of them. Put steps that depend on each other in one job.

To remove a job, delete its file, then remove its import and list entry from `src/cron/registry.ts`. Remove its expression from `crons` too if no other job uses it. For the example job, also delete `test/daily-reminder.test.js`, and remove `CRON_CHAT_ID` from `src/env.ts` and `.dev.vars.example` if you no longer need it.

Jobs receive the same `env` as the webhook handler, so they can use `env.BOT_DATA`. Webhook sessions in that namespace use the `session:` prefix, so give a job's own keys a different one, such as `cron:`. For Telegram calls, use grammY's `Api` as the example does: there is no incoming update, so a `Bot` and its extra `getMe` request are unnecessary.

### Platform behavior

- **Time zone:** Schedules always use UTC and do not follow daylight saving time.
- **Weekdays:** Cloudflare numbers them from `1` (Sunday) to `7` (Saturday), unlike standard cron. Prefer names, such as `0 9 * * mon-fri`.
- **Deploys:** Each deploy replaces the Worker's triggers with the `crons` list, including any added in the dashboard. To disable all of them, deploy `crons = []`. Removing or commenting out the key leaves the deployed triggers running.
- **Failures:** Do not rely on retries or alerts; a failed run is simply recorded. When a job throws, the dispatcher logs its name and error, then marks the whole run as failed once all its jobs finish. Let errors propagate or rethrow them, and await all work in the job.
- **Monitoring:** Check the Worker's Cron Events in the Cloudflare dashboard, or run `npx wrangler tail` for live logs. New Workers can take up to 30 minutes to show events. To keep logs, enable [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).

| [Limit](https://developers.cloudflare.com/workers/platform/limits/) | Free       | Paid                                                                                |
| ------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- |
| Cron Triggers per account                                           | 5          | 1,000                                                                               |
| CPU time per run                                                    | 10 ms      | 30 seconds by default, up to 5 minutes; 15 minutes for intervals of an hour or more |
| Subrequests per run                                                 | 50         | 10,000 by default                                                                   |
| Wall-clock time per run                                             | 15 minutes | 15 minutes                                                                          |

Each Telegram API call is a subrequest, so jobs that message many chats can quickly reach the Free limit.

## Project Structure

```
├── src/
│   ├── index.ts          # Main worker entry point and webhook bot
│   ├── cron/
│   │   ├── dispatcher.ts # Runs the jobs that match a schedule
│   │   ├── registry.ts   # List of scheduled jobs
│   │   └── jobs/         # One file per scheduled job
│   │       └── daily-reminder.ts
│   └── env.ts            # Worker bindings and secrets
├── test/
│   ├── cron.test.js      # Scheduled job dispatcher and registry tests
│   ├── daily-reminder.test.js # Example job tests
│   └── worker.test.js    # Bundled Worker webhook smoke test
├── .dev.vars.example    # Local secret configuration example
├── .nvmrc               # Recommended Node.js version
├── package.json          # Dependencies and scripts
├── package-lock.json     # Reproducible dependency versions
├── tsconfig.json         # TypeScript configuration
├── wrangler.toml         # Cloudflare Workers configuration
└── README.md            # This file
```

## License

MIT License - see [LICENSE](LICENSE) file for details.
