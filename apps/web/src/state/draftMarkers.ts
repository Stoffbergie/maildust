import type { ConversationId } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { draftsAtom } from "./compose";

const UNSENT = new Set(["editing", "failed", "uncertain"]);

/** The conversations with a reply or forward still being written, for the row's draft marker. */
export const conversationsWithDraftsAtom = Atom.make((get): ReadonlySet<ConversationId> => {
  const ids = new Set<ConversationId>();
  for (const draft of get(draftsAtom)) {
    if (draft.conversationId !== null && UNSENT.has(draft.status._tag))
      ids.add(draft.conversationId);
  }
  return ids;
});
