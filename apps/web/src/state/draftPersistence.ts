import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  type ComposeAttachment,
  type ComposeDraft,
  draftsAtom,
  resumeSends,
  setDraftPersister,
} from "./compose";
import {
  loadStoredDrafts,
  type SaveResult,
  saveDrafts,
  type StoredAttachmentMeta,
} from "./draftStore";

const SAVE_DELAY_MILLIS = 400;

type StoredDraft = Omit<ComposeDraft, "attachments"> & {
  readonly attachments: ReadonlyArray<StoredAttachmentMeta>;
};

function toStored(draft: ComposeDraft): StoredDraft {
  return {
    ...draft,
    pendingAttachments: 0,
    attachments: draft.attachments.map((attachment) => ({
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.size,
    })),
  };
}

function isWorthKeeping(draft: ComposeDraft): boolean {
  if (draft.status._tag !== "editing") return true;
  return (
    draft.kind !== "new" ||
    draft.to.length + draft.cc.length + draft.bcc.length > 0 ||
    draft.subject.trim() !== "" ||
    draft.text.trim() !== "" ||
    draft.attachments.length > 0
  );
}

let saved = new Map<string, ComposeDraft>();
let savedAttachmentIds = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let restoring: Promise<void> | null = null;

async function saveNow(): Promise<SaveResult> {
  const current = appAtomRegistry.get(draftsAtom).filter(isWorthKeeping);
  const currentIds = new Set(current.map((draft) => draft.id));
  const changed = current.filter((draft) => saved.get(draft.id) !== draft);
  const removed = [...saved.keys()].filter((id) => !currentIds.has(id));
  const attachments = new Map<string, ComposeAttachment>();
  for (const draft of current) {
    for (const attachment of draft.attachments) attachments.set(attachment.id, attachment);
  }
  const newAttachments = [...attachments.values()].filter(
    (attachment) => !savedAttachmentIds.has(attachment.id),
  );
  const goneAttachments = [...savedAttachmentIds].filter((id) => !attachments.has(id));
  if (
    changed.length === 0 &&
    removed.length === 0 &&
    newAttachments.length === 0 &&
    goneAttachments.length === 0
  ) {
    return "saved";
  }
  const result = await saveDrafts({
    put: changed.map(toStored),
    removeDraftIds: removed,
    putAttachments: newAttachments,
    removeAttachmentIds: goneAttachments,
  });
  if (result !== "saved") return result;
  saved = new Map(current.map((draft) => [draft.id, draft]));
  savedAttachmentIds = new Set(attachments.keys());
  return result;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), SAVE_DELAY_MILLIS);
}

function hydrate(
  stored: StoredDraft,
  attachments: ReadonlyMap<string, ComposeAttachment>,
): ComposeDraft {
  const restored = stored.attachments.flatMap((meta) => {
    const attachment = attachments.get(meta.id);
    return attachment === undefined ? [] : [attachment];
  });
  return {
    ...stored,
    conversationId: stored.conversationId ?? null,
    conversationRow: stored.conversationRow ?? null,
    attachments: restored,
  };
}

async function restore(): Promise<void> {
  const stored = await loadStoredDrafts<StoredDraft>();
  const restored = stored.drafts
    .map((draft) => hydrate(draft, stored.attachments))
    .toSorted((left, right) => left.createdAt - right.createdAt);
  saved = new Map(restored.map((draft) => [draft.id, draft]));
  savedAttachmentIds = new Set(stored.attachments.keys());
  const restoredIds = new Set(restored.map((draft) => draft.id));
  appAtomRegistry.update(draftsAtom, (current) => [
    ...restored,
    ...current.filter((draft) => !restoredIds.has(draft.id)),
  ]);
  appAtomRegistry.subscribe(draftsAtom, scheduleSave);
  window.addEventListener("pagehide", () => void saveNow());
  scheduleSave();
  resumeSends(restored);
}

/**
 * Restores the drafts saved before the window last closed, resumes any send that was on its way,
 * and from then on saves every change shortly after it happens. The save a send waits for is
 * available at once and waits for the restore, so no send can skip it.
 */
export function startDraftPersistence(): Promise<void> {
  if (restoring !== null) return restoring;
  const ready = restore();
  restoring = ready;
  setDraftPersister(async () => {
    await ready;
    clearTimeout(saveTimer);
    return saveNow();
  });
  return ready;
}

/** Saves any pending draft changes immediately, waiting for initial restore first. */
export async function flushDraftPersistence(): Promise<SaveResult> {
  await startDraftPersistence();
  clearTimeout(saveTimer);
  return saveNow();
}
