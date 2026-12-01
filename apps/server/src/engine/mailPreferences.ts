import type { ConversationOrder } from "@mailbridge/contracts";
import { parseBuffer } from "bplist-parser";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

/** Mail keeps its settings in its sandbox; an older Mail kept them in the user's preferences. */
const PREFERENCE_FILES = [
  "Library/Containers/com.apple.mail/Data/Library/Preferences/com.apple.mail.plist",
  "Library/Preferences/com.apple.mail.plist",
];
const NEWEST_FIRST_KEY = "ConversationViewSortDescending";
/** Used when Mail's setting cannot be read. */
const FALLBACK_ORDER: ConversationOrder = "newestFirst";

interface ReadPreference {
  readonly path: string;
  readonly modifiedAt: number;
  readonly order: ConversationOrder;
}

function orderIn(bytes: Uint8Array): ConversationOrder {
  try {
    const [root] = parseBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    if (typeof root !== "object" || root === null) return FALLBACK_ORDER;
    const value: unknown = (root as Record<string, unknown>)[NEWEST_FIRST_KEY];
    if (value === false || value === 0) return "oldestFirst";
    return FALLBACK_ORDER;
  } catch {
    return FALLBACK_ORDER;
  }
}

/**
 * Reads how Mail orders a conversation from Mail's own settings file, read-only. The file is read
 * again only when it changes, so this is cheap to ask often.
 */
export const makeConversationOrderReader = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  const lastRead = yield* Ref.make<ReadPreference | null>(null);

  const readFrom = Effect.fn("mailPreferences.readFrom")(function* (path: string) {
    const info = yield* fileSystem.stat(path);
    const modifiedAt = Option.match(info.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    const known = yield* Ref.get(lastRead);
    if (known !== null && known.path === path && known.modifiedAt === modifiedAt) {
      return known.order;
    }
    const order = orderIn(yield* fileSystem.readFile(path));
    yield* Ref.set(lastRead, { path, modifiedAt, order });
    return order;
  });

  return Effect.gen(function* () {
    for (const file of PREFERENCE_FILES) {
      const order = yield* readFrom(`${home}/${file}`).pipe(Effect.option);
      if (Option.isSome(order)) return order.value;
    }
    return FALLBACK_ORDER;
  });
});
