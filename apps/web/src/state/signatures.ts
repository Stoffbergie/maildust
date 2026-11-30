import {
  MAIL_METHODS,
  type AccountId,
  type MailSignature,
  type SignaturesResult,
} from "@mailbridge/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { makeLoadable } from "./loadable";

/** The user's Mail signatures and which one each account puts on new mail. */
export const signatures = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.signaturesList]({})),
);

/** The signature Mail puts on mail from this account, or null when it adds none. */
export function signatureFor(accountId: AccountId | null): MailSignature | null {
  return signatureIn(appAtomRegistry.get(signatures.atom).value, accountId);
}

export function signatureIn(
  loaded: SignaturesResult | null,
  accountId: AccountId | null,
): MailSignature | null {
  if (accountId === null || loaded === null) return null;
  const choice = loaded.accounts.find((entry) => entry.accountId === accountId);
  const id = choice?.selectedId ?? null;
  if (id === null) return null;
  return loaded.signatures.find((signature) => signature.id === id) ?? null;
}
