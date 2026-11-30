import { useAtomValue } from "@effect/atom-react";
import type { Account, Mailbox, MailboxRole } from "@mailbridge/contracts";
import {
  ArchiveIcon,
  ChevronRightIcon,
  FileTextIcon,
  FlagIcon,
  FolderIcon,
  InboxIcon,
  MailIcon,
  OctagonAlertIcon,
  SendIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-react";
import type * as React from "react";

import { MOD } from "~/commands";
import { mailboxName, mailboxRows } from "~/lib/mailboxOrder";
import { cn, formatCount } from "~/lib/utils";
import { startNewMessage } from "~/state/compose";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts, scopeCounts } from "~/state/mailData";
import {
  FLAGGED_KEY,
  type ScopeKey,
  UNIFIED_INBOX_KEY,
  UNREAD_KEY,
  mailboxScopeKey,
} from "~/state/scopes";
import { currentScopeAtom, selectScope } from "~/state/selection";
import { collapsedAccountsAtom, setFocusRegion, toggleAccountCollapsed } from "~/state/ui";

import { Outbox } from "./Outbox";
import { SidebarStatus } from "./SidebarStatus";
import { Button } from "./ui/button";
import { Kbd, KbdGroup } from "./ui/kbd";
import { Tooltip } from "./ui/tooltip";

const ROLE_ICONS: Record<MailboxRole, React.ComponentType<{ className?: string }>> = {
  inbox: InboxIcon,
  drafts: FileTextIcon,
  sent: SendIcon,
  archive: ArchiveIcon,
  junk: OctagonAlertIcon,
  trash: Trash2Icon,
  other: FolderIcon,
};

const isDesktop = typeof window !== "undefined" && window.mailbridgeDesktop !== undefined;

function ScopeRow({
  scopeKey,
  label,
  icon: Icon,
  count,
  depth = 0,
  emphasised = false,
}: {
  readonly scopeKey: ScopeKey;
  readonly label: string;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly count?: number;
  readonly depth?: number;
  readonly emphasised?: boolean;
}) {
  const selected = useAtomValue(currentScopeAtom) === scopeKey;
  return (
    <button
      type="button"
      data-scope={scopeKey}
      aria-current={selected ? "page" : undefined}
      onPointerDown={(event) => {
        if (event.button === 0) selectScope(scopeKey);
      }}
      onClick={(event) => {
        if (event.detail === 0) selectScope(scopeKey);
      }}
      className={cn(
        "group flex h-7 w-full items-center gap-2 rounded-md pr-2 text-left text-[13px] outline-none",
        selected ? "bg-sidebar-row-selected text-foreground" : "hover:bg-sidebar-row-hover",
      )}
      style={{ paddingLeft: `${8 + depth * 14}px` }}
    >
      <Icon
        className={cn("size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 ? (
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            emphasised ? "font-semibold text-foreground/80" : "text-muted-foreground",
          )}
        >
          {formatCount(count)}
        </span>
      ) : null}
    </button>
  );
}

function AccountSection({
  account,
  allMailboxes,
}: {
  readonly account: Account;
  readonly allMailboxes: ReadonlyArray<Mailbox>;
}) {
  const collapsed = useAtomValue(collapsedAccountsAtom).has(account.id);
  const rows = mailboxRows(allMailboxes, account.id);
  return (
    <section className="mt-4" data-account={account.id}>
      <button
        type="button"
        onClick={() => toggleAccountCollapsed(account.id)}
        aria-expanded={!collapsed}
        className="group flex h-6 w-full items-center gap-1 rounded-md px-2 text-left font-semibold text-2xs text-muted-foreground outline-none hover:text-foreground"
      >
        <span className="min-w-0 flex-1 truncate">{account.name}</span>
        <ChevronRightIcon
          className={cn(
            "size-3.5 shrink-0 opacity-0 transition-transform group-hover:opacity-100",
            !collapsed && "rotate-90",
          )}
        />
      </button>
      {collapsed ? null : (
        <div className="mt-0.5 flex flex-col gap-px">
          {rows.map((row) => {
            if (row.kind === "folder") {
              return (
                <div
                  key={row.key}
                  className="flex h-7 items-center gap-2 pr-2 text-[13px] text-muted-foreground"
                  style={{ paddingLeft: `${8 + row.depth * 14}px` }}
                >
                  <FolderIcon className="size-4 shrink-0" />
                  <span className="truncate">{row.name}</span>
                </div>
              );
            }
            const { mailbox } = row;
            return (
              <ScopeRow
                key={mailbox.id}
                scopeKey={mailboxScopeKey(mailbox.id)}
                label={mailboxName(mailbox)}
                icon={ROLE_ICONS[mailbox.role]}
                count={
                  mailbox.role === "sent" || mailbox.role === "trash" ? 0 : mailbox.unreadCount
                }
                emphasised={mailbox.role === "inbox"}
                depth={row.depth}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

function SidebarSkeleton() {
  return (
    <div className="mt-4 flex flex-col gap-2 px-2" aria-hidden="true">
      {[64, 88, 72, 80, 56].map((width) => (
        <div
          key={width}
          className="h-3 rounded bg-foreground/[0.06]"
          style={{ width: `${width}%` }}
        />
      ))}
    </div>
  );
}

export function Sidebar() {
  const loadedAccounts = useAtomValue(accounts.atom);
  const counts = useAtomValue(scopeCounts.atom).value;
  const loadedMailboxes = useAtomValue(visibleMailboxesAtom);
  const allMailboxes = loadedMailboxes.value ?? [];
  const inboxUnread = allMailboxes
    .filter((mailbox) => mailbox.role === "inbox")
    .reduce((total, mailbox) => total + mailbox.unreadCount, 0);
  return (
    <div className="flex h-full min-h-0 flex-col" onPointerDown={() => setFocusRegion("sidebar")}>
      <header
        className={cn(
          "app-drag flex h-[var(--toolbar-height)] shrink-0 items-center justify-end gap-1 pr-2.5",
          isDesktop ? "pl-[78px]" : "pl-3",
        )}
      >
        {isDesktop ? null : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold text-[13px]">
            <MailIcon className="size-4 text-primary" />
            <span>Mailbridge</span>
          </div>
        )}
        <Tooltip
          label="New message"
          shortcut={
            <KbdGroup>
              <Kbd>{MOD}</Kbd>
              <Kbd>N</Kbd>
            </KbdGroup>
          }
        >
          <Button
            variant="ghost"
            size="icon"
            className="app-no-drag"
            aria-label="New message"
            onClick={startNewMessage}
          >
            <SquarePenIcon />
          </Button>
        </Tooltip>
      </header>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3" aria-label="Mailboxes">
        <div className="flex flex-col gap-px">
          <ScopeRow
            scopeKey={UNIFIED_INBOX_KEY}
            label="All Inboxes"
            icon={InboxIcon}
            count={inboxUnread}
            emphasised
          />
          <ScopeRow
            scopeKey={FLAGGED_KEY}
            label="Flagged"
            icon={FlagIcon}
            {...(counts === null ? {} : { count: counts.flagged })}
          />
          <ScopeRow
            scopeKey={UNREAD_KEY}
            label="Unread"
            icon={MailIcon}
            {...(counts === null ? {} : { count: counts.unread })}
          />
        </div>
        {loadedAccounts.value === null ? (
          <SidebarSkeleton />
        ) : (
          loadedAccounts.value.map((account) => (
            <AccountSection key={account.id} account={account} allMailboxes={allMailboxes} />
          ))
        )}
      </nav>
      <Outbox />
      <SidebarStatus />
    </div>
  );
}
