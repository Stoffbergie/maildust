// @effect-diagnostics nodeBuiltinImport:off -- Cursor names are random bytes from Node's crypto.
import * as NodeCrypto from "node:crypto";

import type { ConversationSummary, LocalConnectionId, MessageCursor } from "@maildust/contracts";
import * as Effect from "effect/Effect";

import { invalid } from "./localScope.ts";

const KEPT_CURSORS = 1_000;

/** Where a page left off: the store's own cursor and the rows already read but not yet shown. */
export interface PageState {
  readonly storeCursor: MessageCursor | undefined;
  readonly exhausted: boolean;
  readonly carry: ReadonlyArray<ConversationSummary>;
}

interface SavedPage extends PageState {
  readonly connectionId: LocalConnectionId;
  readonly request: string;
}

const expired = invalid(
  "That cursor is not one this server gave, or it has expired.",
  "Run list or search again from the first page.",
);

/**
 * Cursors handed to callers are random names for state kept here, so a caller never sees the
 * store's own cursor. A cursor only reads on the request and connection it came from, and the
 * oldest are forgotten first.
 */
export function makeLocalCursors() {
  const saved = new Map<string, SavedPage>();

  const save = (page: SavedPage) =>
    Effect.sync(() => {
      const name = NodeCrypto.randomBytes(12).toString("base64url");
      saved.set(name, page);
      for (const oldest of saved.keys()) {
        if (saved.size <= KEPT_CURSORS) break;
        saved.delete(oldest);
      }
      return name;
    });

  const read = Effect.fn("LocalCursors.read")(function* (
    name: string,
    connectionId: LocalConnectionId,
    request: string,
  ) {
    const page = saved.get(name);
    if (page === undefined || page.connectionId !== connectionId || page.request !== request) {
      return yield* expired;
    }
    return page satisfies PageState;
  });

  return { save, read };
}
