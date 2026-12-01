/** What the copy rule needs to know about one copy of a message. */
export interface CopyFacts {
  /** The message the copy belongs to; copies of one message share it. */
  readonly identity: string;
  readonly isRead: boolean;
  /** Whether the copy is inside the list the message is shown for. */
  readonly inScope: boolean;
}

function standsBefore(candidate: CopyFacts, current: CopyFacts): boolean {
  if (candidate.inScope !== current.inScope) return candidate.inScope;
  if (candidate.isRead !== current.isRead) return !candidate.isRead;
  return false;
}

/**
 * One copy for each message, in the order the messages first appear. The copy that stands for a
 * message is the first one inside the list's scope, then the first unread one, then the first.
 */
export function oneCopyEach<T>(
  copies: ReadonlyArray<T>,
  factsOf: (copy: T) => CopyFacts,
): ReadonlyArray<T> {
  const chosen = new Map<string, T>();
  for (const copy of copies) {
    const facts = factsOf(copy);
    const current = chosen.get(facts.identity);
    if (current === undefined || standsBefore(facts, factsOf(current))) {
      chosen.set(facts.identity, copy);
    }
  }
  return [...chosen.values()];
}

/**
 * How many messages a list row holds and how many are unread, counting copies of one message
 * once. A message is unread while any copy of it in the list is.
 */
export function messageCounts(
  members: ReadonlyArray<{ readonly identity: string; readonly isRead: boolean }>,
): { readonly messageCount: number; readonly unreadCount: number } {
  const unreadByMessage = new Map<string, boolean>();
  for (const member of members) {
    const alreadyUnread = unreadByMessage.get(member.identity) ?? false;
    unreadByMessage.set(member.identity, alreadyUnread || !member.isRead);
  }
  let unreadCount = 0;
  for (const isUnread of unreadByMessage.values()) {
    if (isUnread) unreadCount += 1;
  }
  return { messageCount: unreadByMessage.size, unreadCount };
}
