import type { Env } from "../env.ts";

export interface ScheduledJob {
  // Identifies the job in logs.
  name: string;
  // UTC schedule. It must exactly match an entry in triggers.crons in
  // wrangler.toml. Several jobs can share one schedule.
  cron: string;
  run: (controller: ScheduledController, env: Env) => Promise<unknown>;
}

export async function runScheduledJobs(
  controller: ScheduledController,
  env: Env,
  jobs: ScheduledJob[],
): Promise<void> {
  const matchingJobs = jobs.filter((job) => job.cron === controller.cron);
  if (matchingJobs.length === 0) {
    throw new Error(`No scheduled job registered for "${controller.cron}"`);
  }

  // Run every job to completion, even if another one fails.
  const failedJobs: string[] = [];
  await Promise.all(
    matchingJobs.map(async (job) => {
      try {
        await job.run(controller, env);
      } catch (error) {
        console.error(`Scheduled job "${job.name}" failed:`, error);
        failedJobs.push(job.name);
      }
    }),
  );

  // Throw so Cloudflare records the cron run as failed.
  if (failedJobs.length > 0) {
    throw new Error(`Scheduled jobs failed: ${failedJobs.join(", ")}`);
  }
}
