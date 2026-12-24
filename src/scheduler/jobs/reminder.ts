import { Api, GrammyError } from "grammy";
import type { AdHocJob } from "../job.ts";

export interface ReminderPayload {
  chatId: number;
  // Topic the reminder was created in, for groups that use topics.
  threadId?: number;
  text: string;
}

export const reminder: AdHocJob<ReminderPayload> = {
  type: "reminder",
  maxPending: 20,
  async run({ chatId, threadId, text }, { env }) {
    // Give up on a stalled request early so it doesn't hold up later jobs.
    const api = new Api(env.BOT_TOKEN, { timeoutSeconds: 30 });
    const send = (targetChatId: number) =>
      api.sendMessage(targetChatId, `⏰ Reminder: ${text}`, {
        message_thread_id: threadId,
      });

    try {
      await send(chatId);
    } catch (error) {
      // A group gets a new ID when it is upgraded to a supergroup.
      const newChatId =
        error instanceof GrammyError
          ? error.parameters.migrate_to_chat_id
          : undefined;
      if (newChatId === undefined) throw error;
      await send(newChatId);
    }
  },
};
