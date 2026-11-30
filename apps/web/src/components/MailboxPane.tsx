import { useAtomValue } from "@effect/atom-react";
import type { Account, Mailbox } from "@mailbridge/contracts";
import { Link } from "@tanstack/react-router";

import { cn } from "~/lib/utils";
import { accountsAtom, mailboxesAtom } from "~/state/mail";
import {
  FLAGGED_KEY,
  type ScopeKey,
  UNIFIED_INBOX_KEY,
  UNREAD_KEY,
  mailboxScopeKey,
} from "~/state/scopes";

import { ResultNotice } from "./ResultNotice";

function ScopeLink(props: {
  readonly scopeKey: ScopeKey;
  readonly selected: boolean;
  readonly label: string;
  readonly count?: number;
  readonly depth?: number;
}) {
  return (
    <Link
      to="/"
      search={{ scope: props.scopeKey }}
      data-scope={props.scopeKey}
      className={cn(
        "flex items-center justify-between rounded-md px-2 py-1 text-sm hover:bg-muted",
        props.selected && "bg-accent font-medium",
      )}
      style={{ paddingLeft: `${0.5 + (props.depth ?? 0) * 0.75}rem` }}
    >
      <span className="truncate">{props.label}</span>
      {props.count !== undefined && props.count > 0 ? (
        <span className="text-muted-foreground text-xs tabular-nums">{props.count}</span>
      ) : null}
    </Link>
  );
}

function AccountSection(props: {
  readonly account: Account;
  readonly mailboxes: ReadonlyArray<Mailbox>;
  readonly selectedScope: ScopeKey;
}) {
  return (
    <section className="mt-3" data-account={props.account.id}>
      <h3 className="px-2 pb-1 font-semibold text-muted-foreground text-xs uppercase">
        {props.account.name}
      </h3>
      {props.mailboxes.map((mailbox) => {
        const scopeKey = mailboxScopeKey(mailbox.id);
        return (
          <ScopeLink
            key={mailbox.id}
            scopeKey={scopeKey}
            selected={props.selectedScope === scopeKey}
            label={mailbox.displayName}
            count={mailbox.unreadCount}
            depth={mailbox.path.length - 1}
          />
        );
      })}
    </section>
  );
}

export function MailboxPane({ selectedScope }: { readonly selectedScope: ScopeKey }) {
  const accounts = useAtomValue(accountsAtom);
  const mailboxes = useAtomValue(mailboxesAtom);
  if (accounts._tag !== "Success") return <ResultNotice result={accounts} />;
  if (mailboxes._tag !== "Success") return <ResultNotice result={mailboxes} />;
  const inboxUnread = mailboxes.value
    .filter((mailbox) => mailbox.role === "inbox")
    .reduce((total, mailbox) => total + mailbox.unreadCount, 0);
  return (
    <nav className="h-full overflow-y-auto p-2" aria-label="Mailboxes">
      <ScopeLink
        scopeKey={UNIFIED_INBOX_KEY}
        selected={selectedScope === UNIFIED_INBOX_KEY}
        label="All Inboxes"
        count={inboxUnread}
      />
      <ScopeLink scopeKey={FLAGGED_KEY} selected={selectedScope === FLAGGED_KEY} label="Flagged" />
      <ScopeLink scopeKey={UNREAD_KEY} selected={selectedScope === UNREAD_KEY} label="Unread" />
      {accounts.value.map((account) => (
        <AccountSection
          key={account.id}
          account={account}
          mailboxes={mailboxes.value.filter((mailbox) => mailbox.accountId === account.id)}
          selectedScope={selectedScope}
        />
      ))}
    </nav>
  );
}
