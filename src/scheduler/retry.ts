import { GrammyError } from "grammy";
import { PermanentJobError } from "./job.ts";

// Six attempts are spread over about an hour: 10s, 40s, 2m40s, 10m40s, 42m40s.
export const MAX_ATTEMPTS = 6;
const FIRST_RETRY_DELAY_MS = 10_000;
const RETRY_DELAY_FACTOR = 4;

export function retryDelay(attempt: number, error?: unknown): number {
  const backoff = FIRST_RETRY_DELAY_MS * RETRY_DELAY_FACTOR ** (attempt - 1);
  // Telegram says how long to wait when it rate limits a bot.
  const retryAfter =
    error instanceof GrammyError ? (error.parameters.retry_after ?? 0) : 0;
  return Math.max(backoff, retryAfter * 1000);
}

// Whether repeating the same run cannot succeed, for example because the user
// blocked the bot (403) or the chat no longer exists (400). Everything else is
// retried, including network errors and unknown exceptions.
export function isPermanentFailure(error: unknown): boolean {
  if (error instanceof PermanentJobError) return true;
  if (!(error instanceof GrammyError)) return false;
  const code = error.error_code;
  // Telegram answers 401 or 404 when BOT_TOKEN is wrong. That is a problem with
  // the deployment rather than the job, so leave time to correct it.
  const retryable = code === 401 || code === 404 || code === 429;
  return code >= 400 && code < 500 && !retryable;
}
