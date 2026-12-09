const claimedEscapes = new WeakSet<Event>();

/** Marks an Escape event as handled by a popover or menu inside the composer. */
export function claimComposerEscape(event: Event) {
  claimedEscapes.add(event);
}

/** Whether a nested surface inside the composer already handled this Escape event. */
export function isComposerEscapeClaimed(event: Event): boolean {
  return claimedEscapes.has(event);
}
