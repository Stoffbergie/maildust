import {
  ConversationId,
  IsoDateTime,
  MessageKey,
  type MessageActionInput,
  type MessageActionResult,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * When the user settled a conversation in Maildust, found again by the keys of the messages it
 * settled, since a message's row id changes when it moves. The conversation id is the one last
 * seen, kept only as a hint.
 */
export const SettleEntry = Schema.Struct({
  keys: Schema.Array(MessageKey),
  conversationId: ConversationId,
  settledAt: IsoDateTime,
});
export type SettleEntry = typeof SettleEntry.Type;

/** When conversations were settled in Maildust, which orders the Settled place. */
export class Settles extends Context.Service<
  Settles,
  {
    /** Every recorded settle, as last saved. */
    readonly entries: Effect.Effect<ReadonlyArray<SettleEntry>>;
    /**
     * Records the conversations an action Mail answered settled, and forgets the settles of
     * messages it moved anywhere else, such as back to the inbox. A message an action asked for
     * later already answered for is left as that action left it.
     */
    readonly note: (
      input: MessageActionInput,
      result: MessageActionResult,
      startedAtMillis: number,
    ) => Effect.Effect<void>;
  }
>()("@maildust/server/settle/Settles") {}
