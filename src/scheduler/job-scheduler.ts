import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";
import { PermanentJobError } from "./job.ts";
import type { Job } from "./job.ts";
import { isPermanentFailure, MAX_ATTEMPTS, retryDelay } from "./retry.ts";

// Workers Free allows 50 subrequests per invocation, which leaves each job
// about 5. Any other due jobs run in a new invocation right afterwards.
export const MAX_JOBS_PER_ALARM = 10;
// When to try again if an alarm run dies without reaching its end. Alarm runs
// never overlap, so a run may safely take longer than this.
const CRASH_RECOVERY_DELAY_MS = 10_000;
// Slows down a job that reschedules itself to a time that has already passed.
const OVERDUE_RESCHEDULE_DELAY_MS = 60_000;

// Cloudflare only accepts alarms in this range. A job stored outside it would
// make setting the alarm fail, and so block the other jobs too.
function assertValidRunAt(runAt: number): void {
  if (!(runAt > 0 && runAt < Date.UTC(2189, 0))) {
    throw new PermanentJobError(
      `runAt must be a millisecond timestamp before 2189, got ${runAt}`,
    );
  }
}

export interface ScheduleRequest {
  type: string;
  payload: string; // JSON
  runAt: number;
  dedupeKey?: string;
}

export interface PendingJob {
  id: number;
  payload: string; // JSON
  runAt: number;
}

export type ScheduleResult =
  | { ok: true; id: number; runAt: number }
  | { ok: false; reason: "limit-reached"; maxPending: number };

type JobRow = {
  id: number;
  type: string;
  payload: string;
  run_at: number;
  next_attempt_at: number;
  attempts: number;
};

// Runs any number of one-shot jobs on the single alarm of a Durable Object. The
// jobs table is the source of truth and the alarm always tracks its earliest
// next_attempt_at.
//
// Storage writes without an await between them are committed together, so each
// change to the table is followed directly by its alarm update.
export abstract class JobScheduler extends DurableObject<Env> {
  protected abstract readonly jobs: Job[];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Never set the alarm here: this also runs just before alarm() when an
    // alarm wakes the object, and would replace the alarm being delivered.
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        dedupe_key TEXT,
        payload TEXT NOT NULL,
        run_at INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        UNIQUE (type, dedupe_key)
      );
      CREATE INDEX IF NOT EXISTS jobs_next_attempt_at ON jobs (next_attempt_at);
    `);
  }

  async schedule(request: ScheduleRequest): Promise<ScheduleResult> {
    const { type, payload, dedupeKey = null } = request;
    const job = this.findJob(type);
    if (!job) throw new Error(`No job registered for "${type}"`);
    assertValidRunAt(request.runAt);
    const runAt = Math.ceil(request.runAt);
    const { sql } = this.ctx.storage;

    // While a job with the same dedupeKey is pending, return it instead. Without
    // a key this never matches, because NULL is not equal to NULL in SQL.
    const [existing] = sql
      .exec<JobRow>(
        "SELECT * FROM jobs WHERE type = ? AND dedupe_key = ?",
        type,
        dedupeKey,
      )
      .toArray();
    if (existing) {
      return { ok: true, id: existing.id, runAt: existing.run_at };
    }

    if (job.maxPending !== undefined) {
      const { pending } = sql
        .exec<{ pending: number }>(
          "SELECT COUNT(*) AS pending FROM jobs WHERE type = ?",
          type,
        )
        .one();
      if (pending >= job.maxPending) {
        return {
          ok: false,
          reason: "limit-reached",
          maxPending: job.maxPending,
        };
      }
    }

    const { id } = sql
      .exec<{ id: number }>(
        `INSERT INTO jobs (type, dedupe_key, payload, run_at, next_attempt_at)
         VALUES (?, ?, ?, ?, ?) RETURNING id`,
        type,
        dedupeKey,
        payload,
        runAt,
        runAt,
      )
      .one();
    await this.armAlarm();
    return { ok: true, id, runAt };
  }

  async list(type: string): Promise<PendingJob[]> {
    return this.ctx.storage.sql
      .exec<JobRow>(
        "SELECT * FROM jobs WHERE type = ? ORDER BY run_at, id",
        type,
      )
      .toArray()
      .map((row) => ({ id: row.id, payload: row.payload, runAt: row.run_at }));
  }

  // Returns false if there is no such job, for example because it already ran.
  // A job that is running right now still finishes, but is not repeated.
  async cancel(type: string, id: number): Promise<boolean> {
    const cancelled =
      this.ctx.storage.sql
        .exec(
          "DELETE FROM jobs WHERE type = ? AND id = ? RETURNING id",
          type,
          id,
        )
        .toArray().length > 0;
    if (cancelled) await this.armAlarm();
    return cancelled;
  }

  override async alarm(): Promise<void> {
    // Cloudflare stops retrying an alarm after 6 failures. Setting the next one
    // first keeps the queue moving even if a job crashes this invocation, for
    // example by exceeding the CPU limit.
    await this.ctx.storage.setAlarm(Date.now() + CRASH_RECOVERY_DELAY_MS);

    // Run in order, one at a time, which also suits Telegram's per-chat limits.
    for (let count = 0; count < MAX_JOBS_PER_ALARM; count++) {
      const row = this.claimNextDueJob();
      if (!row) break;
      // Without this, the claim would only be saved once the job first waits for
      // something, and a crash before that would undo it.
      await this.ctx.storage.sync();
      await this.runJob(row);
    }

    await this.armAlarm();
  }

  // Counts the attempt and schedules its retry before the job starts, so a job
  // that crashes the invocation moves behind the others and still runs out of
  // attempts.
  private claimNextDueJob(): JobRow | undefined {
    const now = Date.now();
    const { sql } = this.ctx.storage;
    const [row] = sql
      .exec<JobRow>(
        `SELECT * FROM jobs WHERE next_attempt_at <= ?
         ORDER BY next_attempt_at, id LIMIT 1`,
        now,
      )
      .toArray();
    if (!row) return undefined;

    const attempts = row.attempts + 1;
    sql.exec(
      "UPDATE jobs SET attempts = ?, next_attempt_at = ? WHERE id = ?",
      attempts,
      now + retryDelay(attempts),
      row.id,
    );
    return { ...row, attempts };
  }

  // Never throws because of the job itself, so one failure cannot affect others.
  private async runJob(row: JobRow): Promise<void> {
    const { sql } = this.ctx.storage;
    let runAgainAt: number | undefined;

    try {
      if (row.attempts > MAX_ATTEMPTS) {
        throw new PermanentJobError("The last attempt did not finish");
      }
      const job = this.findJob(row.type);
      // Retried like other errors, so pending jobs survive a brief rollback.
      if (!job) throw new Error(`No job registered for "${row.type}"`);
      await job.run(JSON.parse(row.payload), {
        id: row.id,
        env: this.env,
        runAt: row.run_at,
        attempt: row.attempts,
        reschedule(runAt) {
          assertValidRunAt(runAt);
          runAgainAt = Math.ceil(runAt);
        },
      });
    } catch (error) {
      const name = `Job "${row.type}" #${row.id}`;
      if (row.attempts >= MAX_ATTEMPTS || isPermanentFailure(error)) {
        console.error(
          `${name} dropped after attempt ${row.attempts}/${MAX_ATTEMPTS}:`,
          error,
        );
        sql.exec("DELETE FROM jobs WHERE id = ?", row.id);
      } else {
        console.error(
          `${name} failed attempt ${row.attempts}/${MAX_ATTEMPTS}, will retry:`,
          error,
        );
        sql.exec(
          "UPDATE jobs SET next_attempt_at = ? WHERE id = ?",
          Date.now() + retryDelay(row.attempts, error),
          row.id,
        );
      }
      return;
    }

    if (runAgainAt === undefined) {
      sql.exec("DELETE FROM jobs WHERE id = ?", row.id);
    } else {
      const now = Date.now();
      sql.exec(
        `UPDATE jobs SET run_at = ?, next_attempt_at = ?, attempts = 0
         WHERE id = ?`,
        runAgainAt,
        runAgainAt > now ? runAgainAt : now + OVERDUE_RESCHEDULE_DELAY_MS,
        row.id,
      );
    }
  }

  // Points the alarm at the earliest pending job. A time in the past is fine:
  // the alarm then fires immediately.
  private async armAlarm(): Promise<void> {
    const { next } = this.ctx.storage.sql
      .exec<{ next: number | null }>(
        "SELECT MIN(next_attempt_at) AS next FROM jobs",
      )
      .one();
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private findJob(type: string): Job | undefined {
    return this.jobs.find((job) => job.type === type);
  }
}
