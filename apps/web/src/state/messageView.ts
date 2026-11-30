import type { ConversationId } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { isDesignedHtml } from "../lib/html";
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

/** Conversations the user asked to see exactly as sent, not re-set in the app's theme. */
export const originalDesignAtom = Atom.make<{ readonly ids: ReadonlySet<ConversationId> }>({
  ids: new Set<ConversationId>(),
}).pipe(Atom.keepAlive);

export function openMessageIsDesigned(): boolean {
  const html = openLatestDetail()?.body.html ?? null;
  return html !== null && isDesignedHtml(html);
}

function toggleOpenConversationIn(
  atom: Atom.Writable<{ readonly ids: ReadonlySet<ConversationId> }>,
) {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null) return;
  const id = open.row.conversationId;
  appAtomRegistry.update(atom, (current) => {
    const ids = new Set(current.ids);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    return { ids };
  });
}

export function showsOriginalDesign(): boolean {
  const open = appAtomRegistry.get(openConversationAtom);
  return open !== null && appAtomRegistry.get(originalDesignAtom).ids.has(open.row.conversationId);
}

/** Shows the open conversation's designed mail as it was sent, or back in the app's theme. */
export function toggleOriginalDesign() {
  toggleOpenConversationIn(originalDesignAtom);
}

export function openMessageHasHtml(): boolean {
  const html = openLatestDetail()?.body.html ?? null;
  return html !== null && html.trim() !== "";
}

/** Clean reading mode: shows the open conversation's mail as plain text, or back as designed. */
export function togglePlainReading() {
  toggleOpenConversationIn(plainReadingAtom);
}
