// @effect-diagnostics-next-line nodeBuiltinImport:off -- Keys are kept as short hashes, never as Message-IDs.
import * as NodeCrypto from "node:crypto";

import type { MessageKey } from "@mailbridge/contracts";

const MAX_REMEMBERED = 2000;

/** Where the ledger keeps its list between runs. */
export interface LedgerStorage {
  readonly read: () => unknown;
  readonly write: (value: unknown) => void;
}

/** The messages that have notified, remembered across restarts so none notifies twice. */
export interface NotifiedLedger {
  readonly has: (key: MessageKey) => boolean;
  readonly add: (keys: ReadonlyArray<MessageKey>) => void;
}

function hashOf(key: MessageKey): string {
  return NodeCrypto.createHash("sha256").update(key).digest("base64url").slice(0, 22);
}

function readHashes(storage: LedgerStorage): Array<string> {
  const stored = storage.read();
  if (!Array.isArray(stored)) return [];
  return stored.filter((entry): entry is string => typeof entry === "string");
}

/** Keeps the newest 2,000 entries, oldest dropped first. */
export function makeNotifiedLedger(storage: LedgerStorage): NotifiedLedger {
  const hashes = readHashes(storage);
  const known = new Set(hashes);
  return {
    has: (key) => known.has(hashOf(key)),
    add: (keys) => {
      let changed = false;
      for (const key of keys) {
        const hash = hashOf(key);
        if (known.has(hash)) continue;
        known.add(hash);
        hashes.push(hash);
        changed = true;
      }
      if (!changed) return;
      while (hashes.length > MAX_REMEMBERED) {
        const dropped = hashes.shift();
        if (dropped !== undefined) known.delete(dropped);
      }
      storage.write(hashes);
    },
  };
}
