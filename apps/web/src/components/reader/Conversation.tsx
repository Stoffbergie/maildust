import { useAtomValue } from "@effect/atom-react";
import type {
  Address,
  ConversationSummary,
  MessageDetail,
  MessageSummary,
} from "@maildust/contracts";
import { headerDisplayText } from "@maildust/shared/encodedWords";
import { ChevronDownIcon } from "lucide-react";
import { useContext, useLayoutEffect, useState } from "react";

import { displayName, formatAddress } from "~/lib/addresses";
import { dueLine } from "~/lib/snoozeWords";
import { cn, formatLongDate, formatReaderDate, formatShortDay, pluralize } from "~/lib/utils";
import { accounts } from "~/state/mailData";
import { accountNamesAtom, ownAddressesAtom } from "~/state/places";
import { applyPendingToSummary, pendingActionsAtom } from "~/state/pending";
import {
  bodySizedAtomFor,
  conversationFamily,
  conversationMessages,
  conversationViewKey,
  detailAtomFor,
} from "~/state/reader";
import { plainReadingAtom, switchedLookAtom } from "~/state/messageView";
import { conversationOrderAtom } from "~/state/mail";
import { linkedMessageAtom } from "~/state/messageLinks";
import { type ListKey, messageRefKey, refOf } from "~/state/scopes";
import { openConversationAtom } from "~/state/selection";

import { ExactTime } from "../ExactTime";
import { SenderAvatar } from "../SenderAvatar";
import { Tooltip } from "../ui/tooltip";
import { MessageAttachments } from "./attachments/MessageAttachments";
import { useOpenAtFirstUnread } from "./firstUnread";
import { FrameSettlementContext } from "./frameSettlement";
import { InviteCard, filesBesideInvite } from "./InviteCard";
import { QuickActionChips } from "./QuickActionChips";
import { MessageBody } from "./MessageBody";

function isOwn(address: Address, own: ReadonlySet<string>): boolean {
  return own.has(address.address.trim().toLowerCase());
}

function senderName(address: Address, own: ReadonlySet<string>): string {
  return isOwn(address, own) ? "You" : displayName(address);
}

function recipientsPhrase(detail: MessageDetail, own: ReadonlySet<string>): string {
  const recipients = [...detail.to, ...detail.cc];
  const includesYou = recipients.some((recipient) => isOwn(recipient, own));
  const others = recipients.filter((recipient) => !isOwn(recipient, own));
  const first = others[0];
  if (includesYou) {
    if (first === undefined) return "to you";
    if (others.length === 1) return `to you and ${displayName(first)}`;
    return `to you and ${pluralize(others.length, "other")}`;
  }
  if (first === undefined) return "to undisclosed recipients";
  if (others.length === 1) return `to ${displayName(first)}`;
  return `to ${displayName(first)} and ${pluralize(others.length - 1, "other")}`;
}

/** "to you, at Personal": who it went to and which account, opening into every header. */
function RecipientLine({
  detail,
  accountName,
}: {
  readonly detail: MessageDetail;
  readonly accountName: string | null;
}) {
  const own = useAtomValue(ownAddressesAtom);
  const [open, setOpen] = useState(false);
  const phrase = recipientsPhrase(detail, own);
  const summaryLine = accountName === null ? phrase : `${phrase}, at ${accountName}`;
  const toggleButton = (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className="group inline-flex w-fit max-w-full items-center gap-1 rounded-[4px] text-left text-label text-secondary hover:text-fg-read"
      data-recipient-line=""
    >
      <span className="min-w-0 truncate">{summaryLine}</span>
      <ChevronDownIcon
        size={13}
        strokeWidth={2.2}
        aria-hidden="true"
        className={cn(
          "shrink-0 transition-[opacity,transform] duration-150 ease-(--ease-out-quick)",
          open
            ? "rotate-180 opacity-100"
            : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
        )}
      />
    </button>
  );
  if (!open) return toggleButton;
  const rows: Array<readonly [string, string]> = [
    ["From", formatAddress(detail.summary.from)],
    ["To", detail.to.map(formatAddress).join(", ")],
  ];
  if (detail.cc.length > 0) rows.push(["Cc", detail.cc.map(formatAddress).join(", ")]);
  if (detail.bcc.length > 0) rows.push(["Bcc", detail.bcc.map(formatAddress).join(", ")]);
  if (detail.replyTo.length > 0) {
    rows.push(["Reply-To", detail.replyTo.map(formatAddress).join(", ")]);
  }
  rows.push(["Date", formatLongDate(detail.sentAt ?? detail.summary.receivedAt)]);
  return (
    <div className="flex min-w-0 flex-col">
      {toggleButton}
      <dl
        className="grid select-text grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 pt-2 text-label"
        data-recipient-details=""
      >
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-secondary">{label}</dt>
            <dd className={cn("min-w-0 wrap-anywhere text-fg-read", label === "Date" && "tabular")}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function OpenMessage({
  summary,
  accountName,
  onCollapse,
  separated,
}: {
  readonly summary: MessageSummary;
  readonly accountName: string | null;
  readonly onCollapse: (() => void) | null;
  readonly separated: boolean;
}) {
  const detail = useAtomValue(detailAtomFor(summary));
  const bodySized = useAtomValue(bodySizedAtomFor(summary));
  const plain = useAtomValue(plainReadingAtom).ids.has(summary.conversationId);
  const switched = useAtomValue(switchedLookAtom).ids.has(summary.conversationId);
  const own = useAtomValue(ownAddressesAtom);
  const loaded = detail._tag === "Success" && bodySized ? detail.value : null;
  const isWaiting = loaded === null && detail._tag !== "Failure";
  const settlement = useContext(FrameSettlementContext);
  useLayoutEffect(() => (isWaiting ? settlement.begin() : undefined), [isWaiting, settlement]);
  return (
    <article
      className={cn(separated && "border-b border-hairline pb-6")}
      data-message-card="open"
      data-message-id={summary.id}
    >
      <header className="flex items-start gap-3 pt-4.5 pb-5.5">
        <SenderAvatar address={summary.from} size={36} className="mt-px" />
        <div className="flex min-w-0 flex-1 flex-col">
          {onCollapse === null ? (
            <span dir="auto" className="select-text truncate font-medium text-fg">
              {senderName(summary.from, own)}
            </span>
          ) : (
            <Tooltip label="Collapse message" side="top">
              <button
                type="button"
                dir="auto"
                aria-expanded={true}
                onClick={onCollapse}
                className="-mx-1.5 w-fit max-w-full truncate rounded-clip px-1.5 text-left font-medium text-fg transition-colors duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft"
              >
                {senderName(summary.from, own)}
              </button>
            </Tooltip>
          )}
          {loaded === null ? (
            <span className="h-4.5" />
          ) : (
            <RecipientLine detail={loaded} accountName={accountName} />
          )}
        </div>
        <ExactTime
          iso={summary.receivedAt}
          className="tabular shrink-0 self-start text-meta text-secondary"
        >
          {formatReaderDate(summary.receivedAt)}
        </ExactTime>
      </header>
      {detail._tag === "Failure" && loaded === null ? (
        <p className="text-body text-secondary" data-detail-missing="">
          This message is no longer here. It may have moved or been deleted in Mail.
        </p>
      ) : null}
      {loaded === null ? (
        <div className="min-h-16" />
      ) : (
        <>
          <QuickActionChips detail={loaded} />
          <InviteCard detail={loaded} />
          <MessageBody
            body={loaded.body}
            parcels={loaded.parcels}
            plain={plain}
            switched={switched}
            message={messageRefKey(refOf(summary))}
          />
          <MessageAttachments summary={loaded.summary} attachments={filesBesideInvite(loaded)} />
        </>
      )}
    </article>
  );
}

function EarlierMessage({
  summary,
  lastInRun,
  onOpen,
}: {
  readonly summary: MessageSummary;
  readonly lastInRun: boolean;
  readonly onOpen: () => void;
}) {
  const own = useAtomValue(ownAddressesAtom);
  return (
    <div className={cn(lastInRun && "border-b border-hairline")}>
      <button
        type="button"
        aria-expanded={false}
        onClick={onOpen}
        className="-mx-3 my-1 flex w-[calc(100%+1.5rem)] items-center gap-3 rounded-row px-3 py-3 text-left transition-colors duration-120 ease-(--ease-out-quick) hover:bg-faint focus-visible:bg-faint"
        data-message-card="earlier"
      >
        <SenderAvatar address={summary.from} size={28} />
        <span
          dir="auto"
          className={cn(
            "max-w-1/2 min-w-0 truncate",
            summary.isRead ? "text-fg-read" : "font-medium text-fg",
          )}
        >
          {senderName(summary.from, own)}
        </span>
        <span dir="auto" className="min-w-0 flex-1 truncate text-secondary">
          {summary.snippet === "" ? "No text" : summary.snippet}
        </span>
        <ExactTime iso={summary.receivedAt} className="tabular shrink-0 text-meta text-secondary">
          {formatShortDay(summary.receivedAt)}
        </ExactTime>
      </button>
    </div>
  );
}

/**
 * A conversation in the order Mail shows it: newest first, right under the subject, or oldest
 * first. Earlier messages are one line each and open in place when clicked; the newest and any
 * unread are open. Nothing follows the last message. Until the conversation has loaded the
 * list's row stands in for it; after that only what the store returns is shown, so a message
 * moved away does not stay.
 */
/** One quiet line under the subject when the newest message states a deadline still ahead. */
function DeadlineLine({ newest }: { readonly newest: MessageSummary }) {
  const detail = useAtomValue(detailAtomFor(newest));
  const dueOn = detail._tag === "Success" ? detail.value.deadline?.dueOn : undefined;
  const line = dueOn === undefined ? null : dueLine(dueOn);
  if (line === null) return null;
  return (
    <p className="tabular text-meta text-secondary" data-deadline={dueOn}>
      {line}
    </p>
  );
}

export function Conversation({
  row,
  listKey,
  onProgrammaticScroll,
}: {
  readonly row: ConversationSummary;
  /** The list it was opened from, which decides whether trashed messages show. */
  readonly listKey: ListKey;
  readonly onProgrammaticScroll: () => void;
}) {
  const conversation = useAtomValue(
    conversationFamily(conversationViewKey(row.conversationId, listKey)),
  );
  const open = useAtomValue(openConversationAtom);
  const unreadAtOpen =
    open !== null && open.row.conversationId === row.conversationId ? open.unreadAtOpen : null;
  const pending = useAtomValue(pendingActionsAtom);
  const newestFirst = useAtomValue(conversationOrderAtom) === "newestFirst";
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const names = useAtomValue(accountNamesAtom);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const loaded = conversation._tag === "Success";
  const loadedAt = loaded ? conversation.timestamp : 0;
  const focus = row.latest;
  const oldestFirst = conversationMessages(focus, loaded ? conversation.value.messages : null).map(
    (message) => applyPendingToSummary(message, pending, loadedAt),
  );
  const messages = newestFirst ? oldestFirst.toReversed() : oldestFirst;
  const newest = oldestFirst.at(-1) ?? focus;
  const shownSubject = headerDisplayText(focus.subject);
  const linkedMessage = useAtomValue(linkedMessageAtom);
  const accountName = everyAccount.length > 1 ? (names.get(focus.accountId) ?? null) : null;

  function wasUnread(message: MessageSummary): boolean {
    return !message.isRead || (unreadAtOpen?.has(message.id) ?? false);
  }

  function isOpen(message: MessageSummary): boolean {
    const choice = toggled.get(message.id);
    if (choice !== undefined) return choice;
    return message.id === newest.id || message.id === linkedMessage || wasUnread(message);
  }

  const firstUnread = newestFirst ? null : (messages.find(wasUnread) ?? null);
  const anchor = useOpenAtFirstUnread({
    firstUnreadId:
      firstUnread === null || firstUnread.id === messages[0]?.id ? null : firstUnread.id,
    ready: conversation._tag === "Success",
    onScroll: onProgrammaticScroll,
  });

  function toggle(id: string, open: boolean) {
    setToggled((previous) => new Map(previous).set(id, open));
  }

  return (
    <div ref={anchor} className="flex flex-col" data-conversation={row.conversationId}>
      <h2
        dir="auto"
        className="select-text text-balance wrap-anywhere text-subject text-fg"
        data-reader-subject=""
      >
        {shownSubject === "" ? "(No subject)" : shownSubject}
      </h2>
      <DeadlineLine newest={newest} />
      {messages.map((message, index) => {
        const next = messages[index + 1];
        if (isOpen(message)) {
          const isNewest = message.id === newest.id;
          return (
            <OpenMessage
              key={message.id}
              summary={message}
              accountName={accountName}
              separated={
                newestFirst ? next !== undefined : !isNewest && next !== undefined && isOpen(next)
              }
              onCollapse={isNewest ? null : () => toggle(message.id, false)}
            />
          );
        }
        return (
          <EarlierMessage
            key={message.id}
            summary={message}
            lastInRun={
              newestFirst ? next !== undefined && isOpen(next) : next === undefined || isOpen(next)
            }
            onOpen={() => toggle(message.id, true)}
          />
        );
      })}
    </div>
  );
}
