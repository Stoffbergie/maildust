import type { Account, AccountId, MailboxRole } from "@mailbridge/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { accounts, mailboxes } from "./mailData";

/** The mailboxes an action needs in each account, as a person calls them. */
export type NeededMailbox = Extract<MailboxRole, "archive" | "trash" | "junk">;

const MAILBOX_WORDS: Readonly<Record<NeededMailbox, string>> = {
  archive: "Archive",
  trash: "Trash",
  junk: "Junk",
};

/** Accounts whose Archive Mail makes the first time something is settled there. */
const MAKES_ARCHIVE = new Set<Account["kind"]>(["icloud", "imap"]);

/**
 * The accounts among these that have no mailbox for the job and cannot be given one: no Trash, no
 * Junk, or no Archive on an account Mail does not make one for. Accounts the page does not know
 * yet are left to the server.
 */
export function accountsMissing(
  needed: NeededMailbox,
  accountIds: Iterable<AccountId>,
): ReadonlyArray<Account> {
  const everyAccount = appAtomRegistry.get(accounts.atom).value ?? [];
  const everyMailbox = appAtomRegistry.get(mailboxes.atom).value;
  if (everyMailbox === undefined || everyMailbox === null) return [];
  const missing: Array<Account> = [];
  for (const accountId of new Set(accountIds)) {
    const account = everyAccount.find((candidate) => candidate.id === accountId);
    if (account === undefined) continue;
    const has = everyMailbox.some(
      (mailbox) => mailbox.accountId === accountId && mailbox.role === needed,
    );
    if (has) continue;
    if (needed === "archive" && MAKES_ARCHIVE.has(account.kind)) continue;
    missing.push(account);
  }
  return missing;
}

/** "iCloud has no Archive mailbox." or "iCloud and On My Mac have no Archive mailbox." */
export function missingMailboxSentence(
  needed: NeededMailbox,
  missing: ReadonlyArray<Pick<Account, "name">>,
): string {
  const names = missing.map((account) => account.name);
  const word = MAILBOX_WORDS[needed];
  if (names.length <= 1) return `${names[0] ?? "This account"} has no ${word} mailbox.`;
  const listed = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${listed} have no ${word} mailbox.`;
}

/** The accounts these ids name, as the page knows them. */
export function accountsNamed(accountIds: Iterable<AccountId>): ReadonlyArray<Account> {
  const everyAccount = appAtomRegistry.get(accounts.atom).value ?? [];
  const wanted = new Set(accountIds);
  return everyAccount.filter((account) => wanted.has(account.id));
}
