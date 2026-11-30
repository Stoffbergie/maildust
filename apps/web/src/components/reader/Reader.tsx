import { useAtomValue } from "@effect/atom-react";
import type { MessageSummary } from "@mailbridge/contracts";
import {
  ArchiveIcon,
  FlagIcon,
  FolderInputIcon,
  ForwardIcon,
  MailIcon,
  MailOpenIcon,
  ReplyAllIcon,
  ReplyIcon,
  Trash2Icon,
} from "lucide-react";
import type * as React from "react";

import { MOD, replyToFocused } from "~/commands";
import { mailboxName, orderedMailboxes } from "~/lib/mailboxOrder";
import { pluralize } from "~/lib/utils";
import { visibleMailboxesAtom } from "~/state/mail";
import { accounts } from "~/state/mailData";
import {
  actOnSelection,
  resolvedSelectionAtom,
  toggleFlagOnSelection,
  toggleReadOnSelection,
} from "~/state/selection";
import { setFocusRegion } from "~/state/ui";

import { Button } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { Menu, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";
import { Conversation } from "./Conversation";

function Shortcut({ keys }: { readonly keys: ReadonlyArray<string> }) {
  return (
    <KbdGroup>
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </KbdGroup>
  );
}

function ToolbarButton({
  label,
  keys,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly keys: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <Tooltip label={label} shortcut={<Shortcut keys={keys} />}>
      <Button variant="ghost" size="icon" aria-label={label} disabled={disabled} onClick={onClick}>
        {children}
      </Button>
    </Tooltip>
  );
}

function MoveMenu({ targets }: { readonly targets: ReadonlyArray<MessageSummary> }) {
  const allMailboxes = useAtomValue(visibleMailboxesAtom).value ?? [];
  const allAccounts = useAtomValue(accounts.atom).value ?? [];
  const accountId = targets[0]?.accountId;
  const account = allAccounts.find((candidate) => candidate.id === accountId);
  const choices = accountId === undefined ? [] : orderedMailboxes(allMailboxes, accountId);
  const currentMailboxes = new Set(targets.map((target) => target.mailboxId));
  return (
    <Menu>
      <Tooltip label="Move to…" shortcut={<Shortcut keys={["V"]} />}>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label="Move to mailbox"
              disabled={targets.length === 0}
            />
          }
        >
          <FolderInputIcon />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup align="end">
        {account === undefined ? null : <MenuGroupLabel>Move to · {account.name}</MenuGroupLabel>}
        {choices.map((mailbox) => (
          <MenuItem
            key={mailbox.id}
            disabled={currentMailboxes.size === 1 && currentMailboxes.has(mailbox.id)}
            onClick={() => actOnSelection({ _tag: "move", mailboxId: mailbox.id })}
          >
            <span className="truncate">{mailboxName(mailbox)}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function ReaderToolbar({ targets }: { readonly targets: ReadonlyArray<MessageSummary> }) {
  const none = targets.length === 0;
  const single = targets.length === 1;
  const anyUnread = targets.some((target) => !target.isRead);
  const anyUnflagged = targets.some((target) => !target.isFlagged);
  return (
    <header className="app-drag flex h-[var(--toolbar-height)] shrink-0 items-center gap-0.5 px-3">
      <div className="app-no-drag flex items-center gap-0.5">
        <ToolbarButton
          label="Archive"
          keys={["E"]}
          disabled={none}
          onClick={() => actOnSelection({ _tag: "archive" })}
        >
          <ArchiveIcon />
        </ToolbarButton>
        <ToolbarButton
          label="Move to Trash"
          keys={["⌫"]}
          disabled={none}
          onClick={() => actOnSelection({ _tag: "trash" })}
        >
          <Trash2Icon />
        </ToolbarButton>
        <MoveMenu targets={targets} />
        <div className="mx-1.5 h-4 w-px bg-border" />
        <ToolbarButton
          label={anyUnread ? "Mark as read" : "Mark as unread"}
          keys={["U"]}
          disabled={none}
          onClick={toggleReadOnSelection}
        >
          {anyUnread ? <MailOpenIcon /> : <MailIcon />}
        </ToolbarButton>
        <ToolbarButton
          label={anyUnflagged ? "Flag" : "Unflag"}
          keys={["S"]}
          disabled={none}
          onClick={toggleFlagOnSelection}
        >
          <FlagIcon className={!none && !anyUnflagged ? "fill-flag text-flag" : undefined} />
        </ToolbarButton>
      </div>
      <div className="flex-1" />
      <div className="app-no-drag flex items-center gap-0.5">
        <ToolbarButton
          label="Reply"
          keys={[MOD, "R"]}
          disabled={!single}
          onClick={() => replyToFocused("reply")}
        >
          <ReplyIcon />
        </ToolbarButton>
        <ToolbarButton
          label="Reply all"
          keys={["⇧", MOD, "R"]}
          disabled={!single}
          onClick={() => replyToFocused("replyAll")}
        >
          <ReplyAllIcon />
        </ToolbarButton>
        <ToolbarButton
          label="Forward"
          keys={["⇧", MOD, "F"]}
          disabled={!single}
          onClick={() => replyToFocused("forward")}
        >
          <ForwardIcon />
        </ToolbarButton>
      </div>
    </header>
  );
}

function EmptyReader({ hasMessages }: { readonly hasMessages: boolean }) {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-3 pb-16 text-center"
      data-reader-empty=""
    >
      <MailIcon className="size-9 stroke-[1.25] text-faint-foreground" />
      <p className="text-[13px] text-muted-foreground">
        {hasMessages ? "No message selected" : "Nothing to read here"}
      </p>
      <p className="flex items-center gap-1.5 text-2xs text-faint-foreground">
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd>
        <span>to read</span>
        <span className="mx-1">·</span>
        <Kbd>{MOD}K</Kbd>
        <span>for commands</span>
        <span className="mx-1">·</span>
        <Kbd>?</Kbd>
        <span>for shortcuts</span>
      </p>
    </div>
  );
}

function MultiSelection({ targets }: { readonly targets: ReadonlyArray<MessageSummary> }) {
  const unread = targets.filter((target) => !target.isRead).length;
  const flagged = targets.filter((target) => target.isFlagged).length;
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-4 pb-16"
      data-reader-multi=""
    >
      <div className="relative h-20 w-28" aria-hidden="true">
        <div className="absolute inset-x-3 top-0 h-14 rounded-lg border border-border bg-background shadow-sm dark:bg-muted" />
        <div className="absolute inset-x-1.5 top-2 h-14 rounded-lg border border-border bg-background shadow-sm dark:bg-muted" />
        <div className="absolute inset-x-0 top-4 flex h-14 items-center justify-center rounded-lg border border-border bg-background font-semibold text-[17px] shadow-sm tabular-nums dark:bg-muted">
          {targets.length.toLocaleString()}
        </div>
      </div>
      <div className="text-center">
        <p className="font-semibold text-[15px]">{pluralize(targets.length, "message")} selected</p>
        <p className="mt-0.5 text-muted-foreground text-xs">
          {unread.toLocaleString()} unread · {flagged.toLocaleString()} flagged
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5">
        <Button onClick={() => actOnSelection({ _tag: "archive" })}>
          <ArchiveIcon /> Archive
        </Button>
        <Button onClick={() => actOnSelection({ _tag: "trash" })}>
          <Trash2Icon /> Trash
        </Button>
        <Button onClick={toggleReadOnSelection}>
          {unread > 0 ? "Mark as read" : "Mark as unread"}
        </Button>
        <Button onClick={toggleFlagOnSelection}>
          {flagged < targets.length ? "Flag" : "Unflag"}
        </Button>
      </div>
    </div>
  );
}

export function Reader() {
  const resolved = useAtomValue(resolvedSelectionAtom);
  const selected = resolved.messages.filter((message) => resolved.selectedIds.has(message.id));
  const focusInList =
    resolved.focusIndex === -1 ? null : (resolved.messages[resolved.focusIndex] ?? null);
  const focus = focusInList ?? resolved.focus;
  let targets: ReadonlyArray<MessageSummary> = selected;
  if (targets.length === 0 && focus !== null) targets = [focus];
  return (
    <div className="flex h-full min-h-0 flex-col" onPointerDown={() => setFocusRegion("reader")}>
      <ReaderToolbar targets={targets} />
      {selected.length > 1 ? <MultiSelection targets={selected} /> : null}
      {selected.length <= 1 && focus !== null ? (
        <Conversation key={focus.key} focus={focus} />
      ) : null}
      {selected.length <= 1 && focus === null ? (
        <EmptyReader hasMessages={resolved.messages.length > 0} />
      ) : null}
    </div>
  );
}
