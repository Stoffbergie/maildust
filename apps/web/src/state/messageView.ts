import type { ConversationId } from "@mailbridge/contracts";
import { messageLook } from "@mailbridge/shared/messageLook";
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

/**
 * Conversations the user asked to see the other way from how the app shows them: a designed
 * message in the app's theme, or written mail as it was sent.
 */
export const switchedLookAtom = Atom.make<{ readonly ids: ReadonlySet<ConversationId> }>({
  ids: new Set<ConversationId>(),
}).pipe(Atom.keepAlive);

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

export function showsSwitchedLook(): boolean {
  const open = appAtomRegistry.get(openConversationAtom);
  return open !== null && appAtomRegistry.get(switchedLookAtom).ids.has(open.row.conversationId);
}

/** Shows the open conversation the other way: as sent, or in the app's theme. */
export function toggleSwitchedLook() {
  toggleOpenConversationIn(switchedLookAtom);
}

/**
 * Whether the open message is shown as its sender made it, or null when it has no HTML. A
 * designed message is shown as sent and anything else in the app's theme, unless switched.
 */
export function openMessageShownAsSent(): boolean | null {
  const html = openLatestDetail()?.body.html ?? null;
  if (html === null || html.trim() === "") return null;
  const designed = messageLook(html).kind === "designed";
  return showsSwitchedLook() ? !designed : designed;
}

export function openMessageHasHtml(): boolean {
  const html = openLatestDetail()?.body.html ?? null;
  return html !== null && html.trim() !== "";
}

/** Clean reading mode: shows the open conversation's mail as plain text, or back as designed. */
export function togglePlainReading() {
  toggleOpenConversationIn(plainReadingAtom);
}
