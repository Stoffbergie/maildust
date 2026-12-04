// @effect-diagnostics nodeBuiltinImport:off -- Undo ids are random bytes from Node's crypto.
import * as NodeCrypto from "node:crypto";

import type {
  AccountId,
  ConversationId,
  LocalConnectionId,
  MailboxId,
  MessageAction,
  MessageKey,
  SnoozeTarget,
} from "@maildust/contracts";
import { LocalAccessError } from "@maildust/contracts";
import * as Effect from "effect/Effect";

import type { SnoozeEntry } from "../snooze/Snoozes.ts";

const KEPT_UNDOS = 200;

/** A message by what finds it again after it moved: its account and key. */
export interface UndoMessage {
  readonly accountId: AccountId;
  readonly key: MessageKey;
  readonly conversationId: ConversationId;
}

/** One way to take a change back. */
export type UndoStep =
  | {
      readonly _tag: "moveBack";
      readonly home: MailboxId;
      readonly messages: ReadonlyArray<UndoMessage>;
    }
  | {
      readonly _tag: "mark";
      readonly action: Extract<
        MessageAction,
        { readonly _tag: "markRead" | "markUnread" | "flag" | "unflag" }
      >;
      readonly messages: ReadonlyArray<UndoMessage>;
    }
  | {
      readonly _tag: "snooze";
      readonly target: SnoozeTarget;
      /** The record the change left, put back to the one it replaced; null for none. */
      readonly left: SnoozeEntry | null;
      readonly replaced: SnoozeEntry | null;
      readonly accountIds: ReadonlyArray<AccountId>;
    }
  | { readonly _tag: "unblock"; readonly address: string };

export interface UndoRecord {
  readonly connectionId: LocalConnectionId;
  readonly steps: ReadonlyArray<UndoStep>;
}

/**
 * How to take back each recent change, kept while the app runs. An undo id works once, and only
 * for the connection that made the change; the oldest are forgotten first.
 */
export function makeLocalUndos() {
  const records = new Map<string, UndoRecord>();

  const save = (record: UndoRecord) =>
    Effect.sync(() => {
      if (record.steps.length === 0) return null;
      const id = `u${NodeCrypto.randomBytes(8).toString("base64url")}`;
      records.set(id, record);
      for (const oldest of records.keys()) {
        if (records.size <= KEPT_UNDOS) break;
        records.delete(oldest);
      }
      return id;
    });

  const lookUp = (id: string, connectionId: LocalConnectionId, forget: boolean) =>
    Effect.suspend(() => {
      const record = records.get(id);
      if (record === undefined || record.connectionId !== connectionId) {
        return Effect.fail(
          new LocalAccessError({
            code: "notFound",
            detail: "No such undo id, or it was already used.",
            next: "Undo ids work once, for the connection that made the change, until the app restarts.",
          }),
        );
      }
      if (forget) records.delete(id);
      return Effect.succeed(record);
    });

  const find = (id: string, connectionId: LocalConnectionId) => lookUp(id, connectionId, false);

  /** Finds a record and forgets it in one step, so two callers never both carry it out. */
  const take = (id: string, connectionId: LocalConnectionId) => lookUp(id, connectionId, true);

  return { save, find, take };
}
