import type { ConversationId } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { openLatestDetail } from "./openMessage";
import { openConversationAtom } from "./selection";

/** Where the link under the pointer in a message goes, shown quietly at the pane's corner. */
export const hoveredLinkAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

export function setHoveredLink(href: string | null) {
  if (appAtomRegistry.get(hoveredLinkAtom) !== href) appAtomRegistry.set(hoveredLinkAtom, href);
}

/** An image from a message shown large over the app, until closed. */
export const enlargedImageAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

export function enlargeImage(source: string | null) {
  appAtomRegistry.set(enlargedImageAtom, source);
}

/** Conversations the user asked to read as plain text in the app's own type. */
export const plainReadingAtom = Atom.make<{ readonly ids: ReadonlySet<ConversationId> }>({
  ids: new Set<ConversationId>(),
}).pipe(Atom.keepAlive);

export function openMessageHasHtml(): boolean {
  const html = openLatestDetail()?.body.html ?? null;
  return html !== null && html.trim() !== "";
}

/** Clean reading mode: shows the open conversation's mail as plain text, or back as designed. */
export function togglePlainReading() {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null) return;
  const id = open.row.conversationId;
  appAtomRegistry.update(plainReadingAtom, (current) => {
    const ids = new Set(current.ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    return { ids };
  });
}
