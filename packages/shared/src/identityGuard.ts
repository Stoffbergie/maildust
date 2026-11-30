import type {
  AccountId,
  Address,
  CorrespondentHistory,
  IdentityUsage,
} from "@mailbridge/contracts";

/** A message the user sent counts for more than one they received at that address. */
const SENT_WEIGHT = 2;
const RECEIVED_WEIGHT = 1;
const CC_VOTE = 0.5;
/** Messages sent from the usual address before the guard trusts the pattern. */
const MIN_SENT_FROM_USUAL = 3;
/** Share of everything sent to the person that went from the usual address. */
const MIN_USUAL_SHARE = 0.9;

/** The parts of a draft the guard reads. */
export interface IdentityDraft {
  readonly fromAddress: string;
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
}

export interface SuggestedIdentity {
  readonly address: string;
  readonly accountId: AccountId | null;
}

export interface IdentityWarning {
  /** The address the user has always used with these recipients. */
  readonly usual: SuggestedIdentity;
  /** The recipients whose history disagrees with the draft's sender, as written in the draft. */
  readonly recipients: ReadonlyArray<string>;
  /** How many messages went to them from the usual address, and none from this one. */
  readonly sentFromUsual: number;
  /** One short sentence for the user. */
  readonly message: string;
}

export interface IdentityVerdict {
  /** The address the history points to, or null when there is no history with anyone. */
  readonly suggested: SuggestedIdentity | null;
  /** Set only when the evidence against the draft's sender is strong. */
  readonly warning: IdentityWarning | null;
}

function normalise(address: string): string {
  return address.trim().toLowerCase();
}

function score(usage: IdentityUsage): number {
  return usage.sentCount * SENT_WEIGHT + usage.receivedCount * RECEIVED_WEIGHT;
}

function displayName(recipient: Address, history: CorrespondentHistory | undefined): string {
  const name = recipient.name?.trim() ?? "";
  if (name !== "") return name;
  const known = history?.names[0]?.trim() ?? "";
  if (known !== "") return known;
  return recipient.address;
}

interface Disagreement {
  readonly recipient: Address;
  readonly history: CorrespondentHistory;
  readonly usual: IdentityUsage;
}

/**
 * A recipient disagrees with the sender when the user has written to them several times, nearly
 * always from one other address, and neither side has ever used the sender's address.
 */
function disagreementFor(
  recipient: Address,
  history: CorrespondentHistory | undefined,
  from: string,
): Disagreement | null {
  if (history === undefined) return null;
  const usedFrom = history.identities.find((usage) => usage.address === from);
  if (usedFrom !== undefined && (usedFrom.sentCount > 0 || usedFrom.receivedCount > 0)) return null;
  const totalSent = history.identities.reduce((total, usage) => total + usage.sentCount, 0);
  const usual = history.identities.toSorted((left, right) => right.sentCount - left.sentCount)[0];
  if (usual === undefined || usual.sentCount < MIN_SENT_FROM_USUAL) return null;
  if (usual.sentCount / totalSent < MIN_USUAL_SHARE) return null;
  return { recipient, history, usual };
}

function hasUsedSender(history: CorrespondentHistory | undefined, from: string): boolean {
  const usage = history?.identities.find((candidate) => candidate.address === from);
  return usage !== undefined && (usage.sentCount > 0 || usage.receivedCount > 0);
}

function suggest(
  recipients: ReadonlyArray<{ readonly address: string; readonly vote: number }>,
  byAddress: ReadonlyMap<string, CorrespondentHistory>,
): SuggestedIdentity | null {
  const totals = new Map<string, { vote: number; accountId: AccountId | null }>();
  for (const recipient of recipients) {
    const history = byAddress.get(recipient.address);
    if (history === undefined) continue;
    const recipientTotal = history.identities.reduce((total, usage) => total + score(usage), 0);
    if (recipientTotal === 0) continue;
    for (const usage of history.identities) {
      const entry = totals.get(usage.address) ?? { vote: 0, accountId: usage.accountId };
      entry.vote += (recipient.vote * score(usage)) / recipientTotal;
      totals.set(usage.address, entry);
    }
  }
  let best: SuggestedIdentity | null = null;
  let bestVote = 0;
  for (const [address, entry] of totals) {
    if (entry.vote > bestVote) {
      best = { address, accountId: entry.accountId };
      bestVote = entry.vote;
    }
  }
  return best;
}

/**
 * Which of the user's addresses a draft should go from, and a warning when it is going from one
 * the user has never used with its recipients while they always used another. Mixed or thin
 * history never warns: a guard that warns often gets ignored.
 */
export function identityVerdict(
  draft: IdentityDraft,
  history: ReadonlyArray<CorrespondentHistory>,
): IdentityVerdict {
  const byAddress = new Map(history.map((entry) => [normalise(entry.address), entry]));
  const from = normalise(draft.fromAddress);
  const recipients = [
    ...draft.to.map((recipient) => ({ recipient, vote: 1 })),
    ...draft.cc.map((recipient) => ({ recipient, vote: CC_VOTE })),
  ].filter((entry) => normalise(entry.recipient.address) !== from);
  const suggested = suggest(
    recipients.map((entry) => ({ address: normalise(entry.recipient.address), vote: entry.vote })),
    byAddress,
  );
  if (
    recipients.some((entry) =>
      hasUsedSender(byAddress.get(normalise(entry.recipient.address)), from),
    )
  ) {
    return { suggested, warning: null };
  }
  const disagreements = recipients.flatMap((entry) => {
    const found = disagreementFor(
      entry.recipient,
      byAddress.get(normalise(entry.recipient.address)),
      from,
    );
    return found === null ? [] : [found];
  });
  const first = disagreements[0];
  if (first === undefined) return { suggested, warning: null };
  const usualAddress = first.usual.address;
  if (disagreements.some((entry) => entry.usual.address !== usualAddress)) {
    return { suggested, warning: null };
  }
  const names = disagreements.map((entry) => displayName(entry.recipient, entry.history));
  const sentFromUsual = disagreements.reduce((total, entry) => total + entry.usual.sentCount, 0);
  const who = names.length === 1 ? names[0] : `${names.length} of these recipients`;
  return {
    suggested,
    warning: {
      usual: { address: usualAddress, accountId: first.usual.accountId },
      recipients: disagreements.map((entry) => entry.recipient.address),
      sentFromUsual,
      message: `You always write to ${who} from ${usualAddress}, never from ${from}.`,
    },
  };
}
