import type { Job } from "./job.ts";
import { reminderJob } from "./jobs/reminder.ts";

// Every job must be listed here to be scheduled and run.
export const jobs: Job[] = [reminderJob];
