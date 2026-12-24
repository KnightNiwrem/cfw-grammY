import type { AdHocJob } from "./job.ts";
import { reminder } from "./jobs/reminder.ts";

// Every ad-hoc job must be listed here to be scheduled and run.
export const adHocJobs: AdHocJob[] = [reminder];
