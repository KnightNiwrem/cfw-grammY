import type { Context, LazySessionFlavor } from "grammy";

// Extend this interface with the per-chat state your bot needs.
export interface SessionData {
  language: string;
}

export type BotContext = Context & LazySessionFlavor<SessionData>;
