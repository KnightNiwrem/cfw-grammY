import type { Env } from "../env.ts";
import { AlarmScheduler } from "./alarm-scheduler.ts";
import type { AdHocJob } from "./job.ts";
import { adHocJobs } from "./registry.ts";

// The Durable Object class declared in wrangler.toml. Each chat has its own
// instance, so chats do not share jobs, alarms, or failures.
export class ChatScheduler extends AlarmScheduler {
  protected readonly jobs = adHocJobs;
}

export interface ScheduleOptions<Payload> {
  // Milliseconds since the Unix epoch.
  runAt: number;
  // Stored as JSON.
  payload: Payload;
  // Scheduling the same type and key again returns the pending job instead of
  // adding another one.
  key?: string;
}

// Returns undefined when the CHAT_SCHEDULER binding is not enabled.
export function getChatScheduler(env: Env, chatId: number) {
  const stub = env.CHAT_SCHEDULER?.getByName(String(chatId));
  if (!stub) return undefined;

  // Adds payload types to the Durable Object's RPC methods.
  return {
    schedule<Payload>(
      job: AdHocJob<Payload>,
      { payload, ...options }: ScheduleOptions<NoInfer<Payload>>,
    ) {
      return stub.schedule({
        ...options,
        type: job.type,
        payload: JSON.stringify(payload),
      });
    },
    async list<Payload>(job: AdHocJob<Payload>) {
      const pending = await stub.list(job.type);
      return pending.map(({ id, runAt, payload }) => ({
        id,
        runAt,
        payload: JSON.parse(payload) as Payload,
      }));
    },
    cancel<Payload>(job: AdHocJob<Payload>, id: number) {
      return stub.cancel(job.type, id);
    },
  };
}
