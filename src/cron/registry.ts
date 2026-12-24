import type { ScheduledJob } from "./dispatcher.ts";
import { dailyReminder } from "./jobs/daily-reminder.ts";

// Every scheduled job must be listed here to run.
export const scheduledJobs: ScheduledJob[] = [dailyReminder];
