/**
 * Keeps unsent drafts in IndexedDB so a reload or a restart loses nothing. Each draft is its own
 * record without file contents; attachment bytes are stored once, by attachment id, when added.
 * Every call fails soft: without storage the app still works, it just forgets drafts on reload.
 */

const DATABASE_NAME = "mailbridge";
const DATABASE_VERSION = 1;
const DRAFTS = "drafts";
const ATTACHMENTS = "attachments";

export interface StoredAttachmentMeta {
  readonly id: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
}

export interface StoredAttachment extends StoredAttachmentMeta {
  readonly data: Uint8Array;
}

let opening: Promise<IDBDatabase | null> | null = null;

/** True only when this window has no IndexedDB at all; a database that fails to open is not that. */
function storageIsAbsent(): boolean {
  return typeof indexedDB === "undefined";
}

function openDatabase(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    if (storageIsAbsent()) {
      resolve(null);
      return;
    }
    try {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(DRAFTS)) {
          database.createObjectStore(DRAFTS, { keyPath: "id" });
        }
        if (!database.objectStoreNames.contains(ATTACHMENTS)) {
          database.createObjectStore(ATTACHMENTS, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function completed(transaction: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => resolve(false);
    transaction.onabort = () => resolve(false);
  });
}

function readAll<A>(store: IDBObjectStore): Promise<ReadonlyArray<A>> {
  return new Promise((resolve) => {
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result as ReadonlyArray<A>);
    request.onerror = () => resolve([]);
  });
}

/** Every stored draft record and every stored attachment, or nothing when storage is unavailable. */
export async function loadStoredDrafts<Draft>(): Promise<{
  readonly drafts: ReadonlyArray<Draft>;
  readonly attachments: ReadonlyMap<string, StoredAttachment>;
}> {
  const database = await openDatabase();
  if (database === null) return { drafts: [], attachments: new Map() };
  try {
    const transaction = database.transaction([DRAFTS, ATTACHMENTS], "readonly");
    const [drafts, attachments] = await Promise.all([
      readAll<Draft>(transaction.objectStore(DRAFTS)),
      readAll<StoredAttachment>(transaction.objectStore(ATTACHMENTS)),
    ]);
    return {
      drafts,
      attachments: new Map(attachments.map((attachment) => [attachment.id, attachment])),
    };
  } catch {
    return { drafts: [], attachments: new Map() };
  }
}

/**
 * `unavailable` means this window has no IndexedDB at all, so nothing stale can come back. A
 * database that exists but fails to open or write is `failed`.
 */
export type SaveResult = "saved" | "failed" | "unavailable";

/**
 * Writes the drafts that changed and the attachments not stored yet, and removes drafts and
 * attachments that are gone.
 */
export async function saveDrafts<Draft extends { readonly id: string }>(options: {
  readonly put: ReadonlyArray<Draft>;
  readonly removeDraftIds: ReadonlyArray<string>;
  readonly putAttachments: ReadonlyArray<StoredAttachment>;
  readonly removeAttachmentIds: ReadonlyArray<string>;
}): Promise<SaveResult> {
  if (storageIsAbsent()) return "unavailable";
  const database = await openDatabase();
  if (database === null) return "failed";
  try {
    const transaction = database.transaction([DRAFTS, ATTACHMENTS], "readwrite");
    const drafts = transaction.objectStore(DRAFTS);
    const attachments = transaction.objectStore(ATTACHMENTS);
    for (const draft of options.put) drafts.put(draft);
    for (const id of options.removeDraftIds) drafts.delete(id);
    for (const attachment of options.putAttachments) attachments.put(attachment);
    for (const id of options.removeAttachmentIds) attachments.delete(id);
    return (await completed(transaction)) ? "saved" : "failed";
  } catch {
    return "failed";
  }
}
