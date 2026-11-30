import type { Account, Address, CorrespondentHistory } from "@mailbridge/contracts";
import { type IdentityVerdict, identityVerdict } from "@mailbridge/shared/identityGuard";
import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { type ComposeDraft, suggestSender } from "./compose";
import { useCorrespondents } from "./correspondents";
import { accounts } from "./mailData";

export interface SenderGuard {
  readonly verdict: IdentityVerdict | null;
  readonly history: ReadonlyArray<CorrespondentHistory>;
}

function recipientsOf(draft: ComposeDraft): ReadonlyArray<Address> {
  return [...draft.to, ...draft.cc];
}

function sendsFrom(everyAccount: ReadonlyArray<Account>, accountId: string, address: string) {
  return everyAccount.some(
    (account) =>
      account.id === accountId &&
      account.identities.some((identity) => identity.address.toLowerCase() === address),
  );
}

/**
 * The right From for a draft. A new message moves to the address the user always uses with its
 * recipients until the user picks one; any draft carries a warning when it goes from an address
 * the user has never used with them, and only then.
 */
export function useSenderGuard(draft: ComposeDraft): SenderGuard {
  const history = useCorrespondents(recipientsOf(draft));
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const verdict =
    draft.fromAddress === null || recipientsOf(draft).length === 0
      ? null
      : identityVerdict({ fromAddress: draft.fromAddress, to: draft.to, cc: draft.cc }, history);
  const suggested = verdict?.suggested ?? null;
  const canSuggest =
    draft.kind === "new" &&
    draft.fromChosen !== true &&
    suggested !== null &&
    suggested.accountId !== null &&
    sendsFrom(everyAccount, suggested.accountId, suggested.address);
  useEffect(() => {
    if (!canSuggest || suggested === null || suggested.accountId === null) return;
    const identity = everyAccount
      .find((account) => account.id === suggested.accountId)
      ?.identities.find((candidate) => candidate.address.toLowerCase() === suggested.address);
    if (identity !== undefined) suggestSender(draft.id, suggested.accountId, identity.address);
  }, [canSuggest, suggested, everyAccount, draft.id]);
  return { verdict, history };
}
