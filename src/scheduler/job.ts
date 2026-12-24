import type { Env } from "../env.ts";

export interface JobContext {
  // ID returned when the job was scheduled. It is unique within one scheduler.
  id: number;
  env: Env;
  // When the job was meant to run, in milliseconds since the Unix epoch. This
  // stays the same when a failed run is retried.
  scheduledTime: number;
  // Starts at 1 and increases with each retry.
  attempt: number;
  // Keeps the job and runs it again at the given time instead of completing it.
  // Only takes effect if this run succeeds and the job was not cancelled. If the
  // time has already passed, the job runs about a minute later.
  reschedule: (runAt: number) => void;
}

export interface AdHocJob<Payload = unknown> {
  // Stored with every pending job, so renaming it orphans those jobs.
  type: string;
  // Most jobs of this type that one scheduler keeps at once. Default: no limit.
  maxPending?: number;
  // Runs at least once per schedule: a run can repeat after a crash or a failure.
  // Payloads are stored as JSON. This uses method syntax so that jobs with
  // different payloads fit in one registry.
  run(payload: Payload, context: JobContext): Promise<unknown>;
}

// Throw this from a job to drop it immediately instead of retrying it.
export class PermanentJobError extends Error {
  override name = "PermanentJobError";
}
