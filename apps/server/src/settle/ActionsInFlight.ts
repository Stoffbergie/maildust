import type {
  AccountId,
  ConversationId,
  MessageAction,
  MessageActionInput,
  MessageId,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as MailStore from "../store/MailStore.ts";
import * as MailStoreWatcher from "../store/MailStoreWatcher.ts";

/** An action sent to Mail and not carried out yet that takes mail out of the unread count. */
export interface ActionInFlight {
  readonly messageIds: ReadonlySet<MessageId>;
  readonly conversationIds: ReadonlySet<ConversationId>;
  /** Whether it moves the mail out of the inbox, rather than marking it read. */
  readonly movesOut: boolean;
}

/**
 * Actions sent to Mail and not yet carried out. While one runs, the mail it settles, deletes,
 * moves away or marks read can stop counting as unread, so the Dock badge and the unread counts
 * drop the moment the action is taken rather than when Mail finishes it.
 */
export class ActionsInFlight extends Context.Service<
  ActionsInFlight,
  {
    /** Runs the action while it counts as in flight, telling clients when that starts and ends. */
    readonly around: <A, E, R>(
      input: MessageActionInput,
      action: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly running: Effect.Effect<ReadonlyArray<ActionInFlight>>;
  }
>()("@maildust/server/settle/ActionsInFlight") {}

interface Reach {
  readonly movesOut: boolean;
  /** Mail moves mail only within one account, so a move reaches only the destination's. */
  readonly accountId: AccountId | null;
}

const make = Effect.gen(function* () {
  const store = yield* MailStore.MailStore;
  const watcher = yield* MailStoreWatcher.MailStoreWatcher;
  const running = new Map<number, ActionInFlight>();
  let nextId = 0;

  const reachOf = Effect.fn("ActionsInFlight.reachOf")(function* (action: MessageAction) {
    if (action._tag === "markRead") {
      const reach: Reach = { movesOut: false, accountId: null };
      return reach;
    }
    if (action._tag === "archive" || action._tag === "trash") {
      const reach: Reach = { movesOut: true, accountId: null };
      return reach;
    }
    if (action._tag !== "move") return null;
    const mailboxes = yield* store.listMailboxes.pipe(Effect.orElseSucceed(() => []));
    const destination = mailboxes.find((mailbox) => mailbox.id === action.mailboxId);
    if (destination === undefined || destination.role === "inbox") return null;
    const reach: Reach = { movesOut: true, accountId: destination.accountId };
    return reach;
  });

  const inFlightFor = Effect.fn("ActionsInFlight.inFlightFor")(function* (
    input: MessageActionInput,
  ) {
    const reach = yield* reachOf(input.action);
    if (reach === null) return null;
    const found = yield* store.resolveMessages(input.messages).pipe(Effect.orElseSucceed(() => []));
    const reached = found.flatMap((message) => {
      if (Option.isNone(message)) return [];
      const inReach = reach.accountId === null || message.value.accountId === reach.accountId;
      return inReach ? [message.value] : [];
    });
    if (reached.length === 0) return null;
    const inFlight: ActionInFlight = {
      messageIds: new Set(reached.map((message) => message.id)),
      conversationIds: new Set(reached.map((message) => message.conversationId)),
      movesOut: reach.movesOut,
    };
    return inFlight;
  });

  const begin = Effect.fn("ActionsInFlight.begin")(function* (input: MessageActionInput) {
    const inFlight = yield* inFlightFor(input);
    if (inFlight === null) return null;
    nextId += 1;
    const id = nextId;
    running.set(id, inFlight);
    yield* watcher.announce([]);
    return id;
  });

  const end = Effect.fn("ActionsInFlight.end")(function* (id: number | null) {
    if (id === null) return;
    running.delete(id);
    yield* watcher.announce([]);
  });

  return ActionsInFlight.of({
    around: Effect.fn("ActionsInFlight.around")(function* <A, E, R>(
      input: MessageActionInput,
      action: Effect.Effect<A, E, R>,
    ) {
      return yield* Effect.acquireUseRelease(begin(input), () => action, end);
    }),
    running: Effect.sync(() => [...running.values()]),
  });
});

export const layer = Layer.effect(ActionsInFlight, make);
