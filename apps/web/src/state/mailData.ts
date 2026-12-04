import { MAIL_METHODS, type Account, type Mailbox, type MailboxRole } from "@maildust/contracts";

import * as MailClient from "../rpc/client";
import { makeLoadable } from "./loadable";

export const accounts = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.accountsList]({})),
);

export const mailboxes = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.mailboxesList]({})),
);

/** How many messages the Flagged and Unread lists hold. */
export const scopeCounts = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.messagesCounts]({})),
);

/** How many conversations the Inbox shows as unread, across every account and in each. */
export const inboxUnread = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.messagesInboxUnread]({})),
);

/** Where the inbox starts, whether the day-one question was answered, and the full count. */
export const inboxStart = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.inboxStartGet]({})),
);

export function findMailboxByRole(
  allMailboxes: ReadonlyArray<Mailbox>,
  accountId: Account["id"],
  role: MailboxRole,
): Mailbox | undefined {
  return allMailboxes.find((mailbox) => mailbox.accountId === accountId && mailbox.role === role);
}
