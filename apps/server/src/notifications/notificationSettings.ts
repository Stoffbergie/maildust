import type {
  NotificationAllowance,
  NotificationSettings,
  NotificationSettingsInput,
} from "@mailbridge/contracts";
import { parseBuffer } from "bplist-parser";
import * as ByteSize from "effect/ByteSize";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

/**
 * macOS keeps every app's notification setting in one file: in usernoted's group container since
 * macOS 15, in the user's preferences before that.
 */
const SETTINGS_FILES = [
  "Library/Group Containers/group.com.apple.usernoted/Library/Preferences/group.com.apple.usernoted.plist",
  "Library/Preferences/com.apple.ncprefs.plist",
];
const MAIL_BUNDLE_ID = "com.apple.mail";
/** The "Allow notifications" switch in an app's entry. */
const ALLOW_NOTIFICATIONS_FLAG = 1 << 25;
/** The real file is a few tens of kilobytes; anything far larger is not read. */
const MAX_FILE_BYTES = 8n * 1024n * 1024n;
/** An app that has never asked records no authorization request. */
const NEVER_REQUESTED = 0;

type AppEntries = ReadonlyMap<string, NotificationAllowance>;

interface ReadFile {
  readonly path: string;
  readonly modifiedAt: number;
  readonly entries: AppEntries;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function allowanceOf(entry: Record<string, unknown>): NotificationAllowance {
  const flags = typeof entry.flags === "number" ? entry.flags : 0;
  if ((flags & ALLOW_NOTIFICATIONS_FLAG) !== 0) return "allowed";
  if (entry.auth === NEVER_REQUESTED) return "notAsked";
  return "denied";
}

function entriesIn(bytes: Uint8Array): AppEntries | null {
  let root: unknown;
  try {
    [root] = parseBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch {
    return null;
  }
  if (!isRecord(root) || !Array.isArray(root.apps)) return null;
  const entries = new Map<string, NotificationAllowance>();
  for (const entry of root.apps) {
    if (!isRecord(entry) || typeof entry["bundle-id"] !== "string") continue;
    entries.set(entry["bundle-id"], allowanceOf(entry));
  }
  return entries;
}

function allowanceFor(entries: AppEntries | null, bundleId: string): NotificationAllowance {
  if (entries === null) return "unknown";
  return entries.get(bundleId) ?? "notAsked";
}

/**
 * Reads, never writes, the system's notification settings to answer whether an app may notify
 * and whether Apple Mail still does. The file is read again only when it changes.
 */
export const makeNotificationSettingsReader = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME").pipe(Config.withDefault(""));
  const lastRead = yield* Ref.make<ReadFile | null>(null);

  const readFrom = Effect.fn("notificationSettings.readFrom")(function* (path: string) {
    const info = yield* fileSystem.stat(path);
    if (info.type !== "File" || ByteSize.toBigInt(info.size) > MAX_FILE_BYTES) {
      return yield* Effect.fail("unreadable");
    }
    const modifiedAt = Option.match(info.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    const known = yield* Ref.get(lastRead);
    if (known !== null && known.path === path && known.modifiedAt === modifiedAt) {
      return known.entries;
    }
    const entries = entriesIn(yield* fileSystem.readFile(path));
    if (entries === null) return yield* Effect.fail("unreadable");
    yield* Ref.set(lastRead, { path, modifiedAt, entries });
    return entries;
  });

  const readEntries = Effect.gen(function* () {
    if (home === "") return null;
    for (const file of SETTINGS_FILES) {
      const entries = yield* readFrom(`${home}/${file}`).pipe(Effect.option);
      if (Option.isSome(entries)) return entries.value;
    }
    return null;
  });

  return (input: NotificationSettingsInput) =>
    readEntries.pipe(
      Effect.map((entries): NotificationSettings => ({
        app: allowanceFor(entries, input.appBundleId),
        mail: allowanceFor(entries, MAIL_BUNDLE_ID),
      })),
      Effect.withSpan("notificationSettings.read"),
    );
});
