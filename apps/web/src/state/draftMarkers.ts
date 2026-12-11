import type { AccountId, ConversationId } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { type ComposeDraft, draftsAtom, isDraftEmpty } from "./compose";
import { type ListSource, locationOf } from "./scopes";

const UNSENT = new Set(["editing", "failed", "uncertain"]);

function isUnsentVisible(draft: ComposeDraft): boolean {
  return UNSENT.has(draft.status._tag) && !isDraftEmpty(draft);
}

function draftAccountId(draft: ComposeDraft): AccountId | null {
  return draft.accountId ?? draft.conversationRow?.latest.accountId ?? null;
}

function draftSortTime(draft: ComposeDraft): number {
  return draft.updatedAt ?? draft.createdAt;
}

/** The conversations with a reply or forward still being written, for the row's draft marker. */
export const conversationsWithDraftsAtom = Atom.make((get): ReadonlySet<ConversationId> => {
  const ids = new Set<ConversationId>();
  for (const draft of get(draftsAtom)) {
    if (draft.conversationId !== null && UNSENT.has(draft.status._tag))
      ids.add(draft.conversationId);
  }
  return ids;
});

/** Unsent local drafts ready to continue, newest first. */
export const unsentDraftsAtom = Atom.make((get): ReadonlyArray<ComposeDraft> => {
  const visible = get(draftsAtom).filter(isUnsentVisible);
  if (visible.length <= 1) return visible;
  return [...visible].toSorted((left, right) => draftSortTime(right) - draftSortTime(left));
});

/** Count of unsent local drafts, added to the sidebar Drafts badge. */
export const unsentDraftCountAtom = Atom.make((get): number => get(unsentDraftsAtom).length);

/**
 * Unsent local drafts that lead this list: shown at the top of Inbox (above Flagged) and Drafts,
 * narrowed to one account when the place is split by account.
 */
export function draftsForSource(
  drafts: ReadonlyArray<ComposeDraft>,
  source: ListSource,
): ReadonlyArray<ComposeDraft> {
  if (drafts.length === 0 || source._tag !== "scope") return [];
  const location = locationOf(source.scopeKey);
  if (location._tag !== "place") return [];
  if (location.place !== "inbox" && location.place !== "drafts") return [];
  if (location.accountId === null) return drafts;
  return drafts.filter((draft) => draftAccountId(draft) === location.accountId);
}
