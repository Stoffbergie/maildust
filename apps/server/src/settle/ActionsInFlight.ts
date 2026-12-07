import type { ConversationId, MessageAction, MessageActionInput } from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as MailStore from "../store/MailStore.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";

/**
 * Actions sent to Mail and not yet carried out. While one runs, the conversations it settles,
 * deletes, moves away or marks read stop counting as unread, so the Dock badge and the unread
 * counts drop the moment the action is taken rather than when Mail finishes it.
 */
export class ActionsInFlight extends Context.Service<
  ActionsInFlight,
  {
    /** Runs the action with its conversations counted as read, telling clients when that starts and ends. */
    readonly around: <A, E, R>(
      input: MessageActionInput,
      action: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /** Conversations that actions still on their way to Mail take out of the unread count. */
    readonly noLongerUnread: Effect.Effect<ReadonlySet<ConversationId>>;
  }
>()("@maildust/server/settle/ActionsInFlight") {}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const running = new Map<number, ReadonlyArray<ConversationId>>();
  let nextId = 0;

  const takesOutOfUnread = Effect.fn("ActionsInFlight.takesOutOfUnread")(function* (
    action: MessageAction,
  ) {
    if (action._tag === "markRead" || action._tag === "archive" || action._tag === "trash") {
      return true;
    }
    if (action._tag !== "move") return false;
    const mailboxes = yield* store.listMailboxes.pipe(Effect.orElseSucceed(() => []));
    const destination = mailboxes.find((mailbox) => mailbox.id === action.mailboxId);
    return destination !== undefined && destination.role !== "inbox";
  });

  const conversationsOf = Effect.fn("ActionsInFlight.conversationsOf")(function* (
    input: MessageActionInput,
  ) {
    if (!(yield* takesOutOfUnread(input.action))) return [];
    const found = yield* store.resolveMessages(input.messages).pipe(Effect.orElseSucceed(() => []));
    const messages = found.flatMap((message) => (Option.isSome(message) ? [message.value] : []));
    const flagged = new Set(
      messages.filter((message) => message.isFlagged).map((message) => message.conversationId),
    );
    const staysInInbox = (conversationId: ConversationId) =>
      input.action._tag === "archive" && flagged.has(conversationId);
    const conversations = messages.map((message) => message.conversationId);
    return [...new Set(conversations)].filter((conversationId) => !staysInInbox(conversationId));
  });

  const announce = (input: MessageActionInput) =>
    watcher.announce(input.messages.map((message) => message.key));

  const begin = Effect.fn("ActionsInFlight.begin")(function* (input: MessageActionInput) {
    const conversations = yield* conversationsOf(input);
    if (conversations.length === 0) return null;
    nextId += 1;
    const id = nextId;
    running.set(id, conversations);
    yield* announce(input);
    return id;
  });

  const end = Effect.fn("ActionsInFlight.end")(function* (
    id: number | null,
    input: MessageActionInput,
  ) {
    if (id === null) return;
    running.delete(id);
    yield* announce(input);
  });

  return ActionsInFlight.of({
    around: Effect.fn("ActionsInFlight.around")(function* <A, E, R>(
      input: MessageActionInput,
      action: Effect.Effect<A, E, R>,
    ) {
      return yield* Effect.acquireUseRelease(
        begin(input),
        () => action,
        (id) => end(id, input),
      );
    }),
    noLongerUnread: Effect.sync(() => new Set([...running.values()].flat())),
  });
});

export const layer = Layer.effect(ActionsInFlight, make);
