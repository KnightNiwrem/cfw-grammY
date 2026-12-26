# cfw-grammY

A Telegram bot running on Cloudflare Workers using the grammY library.

## Features

- ✨ Built with [grammY](https://grammy.dev/) - The Telegram Bot Framework
- 🚀 Deployed on [Cloudflare Workers](https://workers.cloudflare.com/) for edge computing
- 📦 TypeScript support with proper type definitions
- 🔧 Easy configuration with Wrangler
- 💾 Typed per-chat sessions backed by Cloudflare KV using [grammY's storage adapter](https://github.com/grammyjs/storages)
- ⏰ Optional scheduled jobs using [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- 🔔 Optional ad-hoc jobs, such as user reminders, using [Durable Object alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)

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

3. Configure your local secrets:
```bash
cp .dev.vars.example .dev.vars
```

Edit `.dev.vars` and fill in your Telegram bot token and a random `WEBHOOK_SECRET`, such as the output of `openssl rand -hex 32`. The bot refuses updates until the secret is set. This file is ignored by Git. Use a separate bot for development to avoid interfering with your production webhook.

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

Wrangler builds directly from `src/index.ts`, so no separate build is needed. The local endpoint is `http://localhost:8787`. Telegram requires a publicly reachable HTTPS webhook; use an HTTPS tunnel to forward requests to your local endpoint when testing with Telegram, and [set up the webhook](#setting-up-the-webhook) with the tunnel's URL and the `WEBHOOK_SECRET` from `.dev.vars`.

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

Choose a random webhook secret of up to 256 letters, digits, `_`, or `-`, such as the output of `openssl rand -hex 32`, and store it too:

```bash
npx wrangler secret put WEBHOOK_SECRET
```

Telegram sends this secret with every update. The Worker requires it, because anyone who finds its URL could otherwise send made-up updates, for example to cancel another chat's reminders. While `WEBHOOK_SECRET` is not set, the Worker answers every update with an error.

Then deploy to Cloudflare Workers:

```bash
npm run deploy
```

Wrangler bundles the TypeScript source during deployment and connects `BOT_DATA` to your configured KV namespace.

### Setting up the Webhook

After deployment, set up the webhook for your bot with the same secret:

```bash
curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url": "https://your-worker.your-subdomain.workers.dev", "secret_token": "<YOUR_WEBHOOK_SECRET>"}'
```

If you are updating a bot that was deployed before `WEBHOOK_SECRET` was required, store the secret and run this command before you deploy the new version, so that no updates are refused in between.

## Bot Commands

- `/start` - Welcome message and available commands
- `/ping` - Test if the bot is responsive
- `/help` - Show help information
- `/language [code]` - View or save a language preference for this chat, for example `/language de`
- `/remind <delay> <text>` - Set a reminder, for example `/remind 10m Check the oven`. Delays use `m`, `h`, or `d`
- `/reminders` - List the chat's pending reminders
- `/cancel <id>` - Cancel a reminder

The reminder commands reply that they are not enabled until you [enable ad-hoc jobs](#ad-hoc-jobs).

The bot also echoes back any text messages sent to it.

## Building on the session template

`SessionData` in `src/context.ts` defines your per-chat state. Extend it with fields your bot needs and provide their defaults in `lazySession({ initial: ... })` in `src/index.ts`. To use the session in a command file, type its composer with `BotContext` from `src/context.ts`, as in `src/commands/reminders.ts`. In a handler, use `const session = await ctx.session`, then read or modify its fields. grammY loads and saves the data through `KvAdapter` and `env.BOT_DATA`; each chat's session is stored under `session:<chatId>`. Handlers that never access `ctx.session` perform no session reads or writes.

The `prefix` option in `lazySession` sets the `session:` part, which keeps sessions separate from other data in `BOT_DATA`. Choose it before launch: changing it later makes the bot start fresh sessions, because existing ones stay under their old keys.

The `/language` command demonstrates a preference that survives separate webhook requests. It stores a preference only; add your own translation logic when building your bot.

KV is [eventually consistent](https://developers.cloudflare.com/kv/concepts/how-kv-works/) and [limits writes to the same key to once per second](https://developers.cloudflare.com/kv/platform/limits/). This scaffold suits low-frequency preferences; session updates are not atomic, so account for these limits when adding frequently changing or concurrent state.

## Scheduled jobs

This section covers fixed schedules that you define in code. For jobs created while the bot runs, such as a reminder a user asks for, see [Ad-hoc jobs](#ad-hoc-jobs).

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

## Ad-hoc jobs

Ad-hoc jobs are created at runtime and run once at a chosen time. Each chat gets its own SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/), which stores the chat's pending jobs and sets an alarm for the earliest one. The included example lets users set reminders with `/remind`, `/reminders`, and `/cancel`. In a group, all members share the same reminders. The commands are refused in channel direct messages, where separate private conversations share one chat ID.

**No Durable Object is created by default.** Cloudflare ignores the `ChatScheduler` class until `wrangler.toml` declares it. Durable Objects work on the Workers Free plan.

### Enable ad-hoc jobs

1. Uncomment the last six lines of `wrangler.toml`:

   ```toml
   [[durable_objects.bindings]]
   name = "CHAT_SCHEDULER"
   class_name = "ChatScheduler"
   [exports.ChatScheduler]
   type = "durable-object"
   storage = "sqlite"
   ```

2. Run `npm run deploy`. This creates the Durable Object namespace.

The binding is declared as optional in `src/env.ts`, so the code compiles whether or not it is enabled. `npm run cf-typegen` includes it in the generated types once you uncomment it.

This uses Wrangler's declarative [`exports`](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) setting, which cannot be combined with the older `[[migrations]]`. If your Worker already has Durable Objects under `[[migrations]]`, [move them to `exports`](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#migrate-from-the-legacy-migrations-flow) first, which cannot be undone. While `exports` declares a Durable Object, `wrangler versions upload` fails, so publish with `wrangler deploy`.

### Test locally

Uncomment the same lines and run `npm run dev`. Nothing is created in your Cloudflare account. Unlike Cron Triggers, alarms fire on their own in `wrangler dev`, and pending jobs are kept under `.wrangler/` between restarts.

Send `/remind 1m Test` to your development bot through your HTTPS tunnel. Without a tunnel, post an update yourself, using the `WEBHOOK_SECRET` from `.dev.vars` and the ID of a chat that has started the bot:

```bash
curl "http://localhost:8787" \
  -H "Content-Type: application/json" \
  -H "X-Telegram-Bot-Api-Secret-Token: <YOUR_WEBHOOK_SECRET>" \
  -d '{
  "update_id": 1,
  "message": {
    "message_id": 1,
    "date": 0,
    "chat": { "id": 123456789, "type": "private" },
    "text": "/remind 1m Test",
    "entities": [{ "type": "bot_command", "offset": 0, "length": 7 }]
  }
}'
```

The replies and the reminder are sent through the real Telegram API. Change `update_id` for each new reminder, because a repeated one is treated as the same request.

`npm test` covers scheduling, retries, and the reminder commands without Cloudflare, whether or not the binding is enabled. It replaces Durable Object storage with an in-memory SQLite database and preloads `test/support/cloudflare-workers.js`, because Node.js cannot import `cloudflare:workers`. To run one file after a build:

```bash
node --import ./test/support/cloudflare-workers.js --test test/scheduler.test.js
```

### Add or remove a job

1. Create a file in `src/scheduler/jobs/`. The payload can be anything that survives JSON:

   ```ts
   // src/scheduler/jobs/close-poll.ts
   import { Api } from "grammy";
   import type { Job } from "../job.ts";

   export interface ClosePollPayload {
     chatId: number;
     messageId: number;
   }

   export const closePollJob: Job<ClosePollPayload> = {
     type: "close-poll",
     maxPending: 50,
     async run({ chatId, messageId }, { env }) {
       const api = new Api(env.BOT_TOKEN, { timeoutSeconds: 30 });
       await api.stopPoll(chatId, messageId);
     },
   };
   ```

2. Import it in `src/scheduler/registry.ts` and add it to the list. `npm test` fails if you forget:

   ```ts
   export const jobs: Job[] = [reminderJob, closePollJob];
   ```

3. Schedule it from a handler. `getChatScheduler` returns `undefined` while the binding is not enabled:

   ```ts
   const scheduler = getChatScheduler(env, ctx.chat.id);
   if (!scheduler) return;
   const result = await scheduler.schedule(closePollJob, {
     runAt: Date.now() + 60 * 60 * 1000,
     payload: { chatId: ctx.chat.id, messageId: poll.message_id },
     dedupeKey: `update:${ctx.update.update_id}`,
   });
   ```

   `result.ok` is `false` if the chat already has `maxPending` jobs of this type. The optional `dedupeKey` makes scheduling safe to repeat: while a job with the same type and `dedupeKey` is pending, you get that job back instead of a second one. The scheduler also has `list(closePollJob)` and `cancel(closePollJob, id)`.

You don't need to change `wrangler.toml` for new jobs.

**Recurring jobs:** call `reschedule` from the job's context, for example `reschedule(runAt + 24 * 60 * 60 * 1000)`. The job keeps its ID, so it can still be cancelled. If that time has already passed, for example after an outage, the job runs again about a minute later, once for each interval it missed. To skip missed runs instead, calculate the next time from `Date.now()`.

**Changing a job:** pending jobs outlive deploys. Keep the `type` the same, and make sure `run` still accepts payloads saved by earlier versions.

**Removing a job:** delete its file, then remove its import and list entry from `src/scheduler/registry.ts`. Pending jobs of that type fail, are retried for about an hour, and are then dropped with a log entry.

**Removing the reminder example:** delete `src/commands/reminders.ts`, `src/scheduler/jobs/reminder.ts`, and `test/reminders.test.js`. Then remove `reminderJob` and its import from `src/scheduler/registry.ts`. In `src/index.ts`, remove `optionalHelp` and every use of `reminderCommands` and `reminderHelp`, including their import.

### Disable ad-hoc jobs

If you never deployed with the lines uncommented, just comment them out again. Otherwise the namespace exists and has to be deleted explicitly. **This permanently deletes all pending jobs.**

1. Remove the `export { ChatScheduler }` line from `src/index.ts`.
2. In `wrangler.toml`, remove the `[[durable_objects.bindings]]` block and replace the `exports` entry:

   ```toml
   [exports.ChatScheduler]
   type = "durable-object"
   state = "deleted"
   ```

3. Run `npm run deploy`. Afterwards you can remove the `exports` entry too.

The reminder tests need the exported class, so remove the example as well if you don't plan to enable it again. To remove the whole feature, also delete `src/scheduler/`, `test/scheduler.test.js`, `test/support/durable-objects.js`, and both `CHAT_SCHEDULER` and the `ChatScheduler` import from `src/env.ts`.

### How jobs run

- **Delivery:** Jobs run at least once. In rare cases, such as a crash just after a message was sent, a job runs again and the message is repeated. Alarms usually fire within milliseconds, but Cloudflare can delay them by up to a minute.
- **Failures:** Let errors propagate. A failed job is logged and tried up to 6 times over about an hour, waiting longer each time and at least as long as Telegram's `retry_after`. Other jobs carry on in the meantime.
- **Permanent failures:** A job is dropped immediately when Telegram rejects the request with a `4xx` error, for example because the user blocked the bot. The exceptions are `401`, `404`, and `429`, which point to a wrong token or a rate limit and are retried. Throw `PermanentJobError` from `src/scheduler/job.ts` to drop a job yourself.
- **Several jobs due together:** Jobs of one chat run one after another, up to 10 per alarm. The rest continue in another alarm right away. This leaves each job about 5 of the 50 subrequests on the Free plan. If your jobs need more, lower `MAX_JOBS_PER_ALARM` in `src/scheduler/job-scheduler.ts`.
- **Upgraded groups:** When a group becomes a supergroup, its chat ID changes. Pending reminders are still delivered, but can no longer be listed or cancelled. New reminders are numbered from #1 again, so an ID from before the upgrade may refer to a different reminder.

| Limit                                                                                                       | Free          | Paid                            |
| ----------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------- |
| [Durable Object requests](https://developers.cloudflare.com/durable-objects/platform/pricing/), with alarms | 100,000 a day | 1 million a month included      |
| [SQLite rows written](https://developers.cloudflare.com/durable-objects/platform/pricing/)                  | 100,000 a day | 50 million a month included     |
| [Storage per account](https://developers.cloudflare.com/durable-objects/platform/limits/)                   | 5 GB          | Unlimited; 5 GB-months included |
| [Subrequests per alarm](https://developers.cloudflare.com/workers/platform/limits/)                         | 50            | 10,000 by default               |
| [Wall-clock time per alarm](https://developers.cloudflare.com/workers/platform/limits/)                     | 15 minutes    | 15 minutes                      |

One reminder writes roughly 10 rows from creation to delivery, because index and alarm updates count as well. On the Free plan that allows around 10,000 reminders a day across all chats. Once a daily limit is reached, Durable Objects can fail until it resets at 00:00 UTC.

## Project Structure

```
├── src/
│   ├── index.ts          # Main worker entry point and webhook bot
│   ├── context.ts        # Session data and bot context types
│   ├── commands/
│   │   └── reminders.ts  # Example commands that schedule jobs
│   ├── cron/
│   │   ├── dispatcher.ts # Runs the jobs that match a schedule
│   │   ├── registry.ts   # List of scheduled jobs
│   │   └── jobs/         # One file per scheduled job
│   │       └── daily-reminder.ts
│   ├── scheduler/
│   │   ├── job-scheduler.ts   # Durable Object that stores and runs jobs
│   │   ├── chat-scheduler.ts  # Per-chat instance and its typed client
│   │   ├── job.ts        # Types for defining jobs
│   │   ├── registry.ts   # List of jobs
│   │   ├── retry.ts      # Retry delays and error classification
│   │   └── jobs/         # One file per job
│   │       └── reminder.ts
│   └── env.ts            # Worker bindings and secrets
├── test/
│   ├── cron.test.js      # Scheduled job dispatcher and registry tests
│   ├── daily-reminder.test.js # Example job tests
│   ├── reminders.test.js # Example reminder tests, from command to delivery
│   ├── scheduler.test.js # Job scheduler tests
│   ├── worker.test.js    # Bundled Worker webhook smoke test
│   └── support/          # Durable Object stand-ins for Node.js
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
