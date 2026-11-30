import {
  MessageNotFoundError,
  type MessageRef,
  type SenderSweepInput,
} from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as FakeMailData from "../fake/FakeMailData.ts";
import { findMessage } from "../fake/fakeSeed.ts";
import * as SenderSweep from "./SenderSweep.ts";

/** The same sweep over the fake mailbox: inbox conversations the sender has a message in. */
export const layer = Layer.effect(
  SenderSweep.SenderSweep,
  Effect.gen(function* () {
    const data = yield* FakeMailData.FakeMailData;
    return SenderSweep.SenderSweep.of({
      find: Effect.fn("SenderSweepFake.find")(function* (input: SenderSweepInput) {
        const state = yield* data.read;
        const found = findMessage(state, input.message);
        if (found === undefined) {
          return yield* new MessageNotFoundError({ messageKey: input.message.key });
        }
        const address = found.summary.from.address.toLowerCase();
        const inboxes = new Set(
          state.mailboxes
            .filter((mailbox) => mailbox.role === "inbox")
            .map((mailbox) => mailbox.id),
        );
        const inInbox = [...state.messages.values()].filter(
          (message) =>
            inboxes.has(message.summary.mailboxId) ||
            message.summary.labels.some((label) => inboxes.has(label)),
        );
        const conversations = new Set(
          inInbox
            .filter((message) => message.summary.from.address.toLowerCase() === address)
            .map((message) => message.summary.conversationId),
        );
        const messages: Array<MessageRef> = inInbox
          .filter((message) => conversations.has(message.summary.conversationId))
          .toSorted((left, right) =>
            right.summary.receivedAt.localeCompare(left.summary.receivedAt),
          )
          .map((message) => ({
            id: message.summary.id,
            key: message.summary.key,
            mailboxId:
              message.summary.labels.find((label) => inboxes.has(label)) ??
              message.summary.mailboxId,
          }));
        return { address, conversations: conversations.size, messages };
      }),
    });
  }),
).pipe(Layer.provide(FakeMailData.layer));
