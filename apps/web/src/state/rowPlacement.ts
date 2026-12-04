import type { ConversationSummary, MailboxRole } from "@maildust/contracts";
import { type MailPlace, type PlacementFacts, mailPlaceOf } from "@maildust/shared/placement";
import { stateOf } from "@maildust/shared/threadStatus";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { inboxStart, mailboxes } from "./mailData";

export interface RowFacts extends PlacementFacts {
  readonly archived: boolean;
  readonly startsAt: number | null;
}

function startsAtNow(): number | null {
  const startsAt = appAtomRegistry.get(inboxStart.atom).value?.startsAt ?? null;
  return startsAt === null ? null : Date.parse(startsAt);
}

/** A loaded row's facts once its flag is `flagged`, with its mail where its list found it. */
export function factsWhereFound(
  row: ConversationSummary,
  flagged: boolean,
  foundIn: MailPlace,
): RowFacts {
  const state = stateOf(row.snooze);
  return {
    mail: foundIn,
    state,
    flagged,
    archived: foundIn === "archiveOnly",
    startsAt: startsAtNow(),
  };
}

/**
 * A loaded row's facts once its flag is `flagged`, read from the messages it holds. Its inbox
 * mail is as new as its latest message. Until the mailboxes are known, its mail is taken to be
 * where its list found it.
 */
export function factsOfRow(
  row: ConversationSummary,
  flagged: boolean,
  foundIn: MailPlace,
): RowFacts {
  const allMailboxes = appAtomRegistry.get(mailboxes.atom).value ?? null;
  if (allMailboxes === null) return factsWhereFound(row, flagged, foundIn);
  const startsAt = startsAtNow();
  const state = stateOf(row.snooze);
  const roleOf = new Map(allMailboxes.map((mailbox) => [mailbox.id, mailbox.role]));
  const holds = (role: MailboxRole) =>
    row.members.some(
      (member) =>
        roleOf.get(member.mailboxId) === role ||
        member.labels.some((label) => roleOf.get(label) === role),
    );
  const archived = holds("archive");
  const inboxNewestAt = holds("inbox") ? Date.parse(row.latest.receivedAt) : null;
  const mail = mailPlaceOf({ inboxNewestAt, archived }, startsAt);
  return { mail, state, flagged, archived, startsAt };
}
