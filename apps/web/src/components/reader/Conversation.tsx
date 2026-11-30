import { useAtomValue } from "@effect/atom-react";
import type { Address, MessageDetail, MessageSummary } from "@mailbridge/contracts";
import { FlagIcon, PaperclipIcon, ReplyAllIcon, ReplyIcon } from "lucide-react";
import { useState } from "react";

import { avatarHue, displayName, formatAddress, hasAddress, initials } from "~/lib/addresses";
import { cn, formatListDate, formatLongDate, pluralize } from "~/lib/utils";
import { startReply } from "~/state/compose";
import { applyPendingToSummary, pendingActionsAtom } from "~/state/pending";
import {
  allowRemoteImages,
  conversationFamily,
  detailAtomFor,
  remoteImagesAllowedAtom,
  remoteImagesKey,
} from "~/state/reader";
import { refOf } from "~/state/scopes";

import { Button } from "../ui/button";
import { Tooltip } from "../ui/tooltip";
import { Attachments } from "./Attachments";
import { MessageBody } from "./MessageBody";

function Avatar({
  address,
  size = "md",
}: {
  readonly address: Address;
  readonly size?: "sm" | "md";
}) {
  const hue = avatarHue(address);
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold text-white",
        size === "md" ? "size-8 text-xs" : "size-6 text-[10px]",
      )}
      style={{ background: `oklch(0.62 0.12 ${hue})` }}
    >
      {initials(address)}
    </span>
  );
}

function RecipientLine({ detail }: { readonly detail: MessageDetail }) {
  const [open, setOpen] = useState(false);
  const names = [...detail.to, ...detail.cc].map(displayName);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="max-w-full truncate text-left text-muted-foreground text-xs hover:text-foreground"
      >
        to {names.length === 0 ? "undisclosed recipients" : names.join(", ")}
      </button>
    );
  }
  const rows: Array<readonly [string, string]> = [
    ["From", formatAddress(detail.summary.from)],
    ["To", detail.to.map(formatAddress).join(", ")],
  ];
  if (detail.cc.length > 0) rows.push(["Cc", detail.cc.map(formatAddress).join(", ")]);
  if (detail.bcc.length > 0) rows.push(["Bcc", detail.bcc.map(formatAddress).join(", ")]);
  if (detail.replyTo.length > 0)
    rows.push(["Reply-To", detail.replyTo.map(formatAddress).join(", ")]);
  rows.push(["Date", formatLongDate(detail.sentAt ?? detail.summary.receivedAt)]);
  return (
    <dl
      className="mt-1 grid select-text grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs"
      onDoubleClick={() => setOpen(false)}
    >
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ExpandedMessage({
  summary,
  onCollapse,
  collapsible,
}: {
  readonly summary: MessageSummary;
  readonly onCollapse: () => void;
  readonly collapsible: boolean;
}) {
  const remoteAllowed = useAtomValue(remoteImagesAllowedAtom).has(remoteImagesKey(summary));
  const blockedDetail = useAtomValue(detailAtomFor(summary));
  const remoteDetail = useAtomValue(detailAtomFor(summary, remoteAllowed));
  const detail = remoteAllowed && remoteDetail._tag !== "Success" ? blockedDetail : remoteDetail;
  const loaded = detail._tag === "Success" ? detail.value : null;
  return (
    <article className="px-6 py-5" data-message-card="expanded" data-message-id={summary.id}>
      <header className="flex items-start gap-3">
        <Avatar address={summary.from} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className={cn("flex items-baseline gap-2", collapsible && "cursor-pointer")}
            onClick={collapsible ? onCollapse : undefined}
          >
            <span className="min-w-0 truncate font-semibold text-[13px]">
              {displayName(summary.from)}
            </span>
            {hasAddress(summary.from) ? (
              <span className="hidden min-w-0 truncate text-muted-foreground text-xs sm:inline">
                {summary.from.address}
              </span>
            ) : null}
            <span className="ml-auto shrink-0 text-muted-foreground text-xs tabular-nums">
              {formatLongDate(loaded?.sentAt ?? summary.receivedAt)}
            </span>
          </div>
          {loaded === null ? <div className="h-4" /> : <RecipientLine detail={loaded} />}
        </div>
        {loaded === null ? null : (
          <div className="-mt-1 -mr-2 flex shrink-0 gap-0.5">
            <Tooltip label="Reply">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Reply"
                onClick={() => startReply("reply", loaded)}
              >
                <ReplyIcon />
              </Button>
            </Tooltip>
            <Tooltip label="Reply all">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Reply all"
                onClick={() => startReply("replyAll", loaded)}
              >
                <ReplyAllIcon />
              </Button>
            </Tooltip>
          </div>
        )}
      </header>
      <div className="mt-4 pl-11">
        {detail._tag === "Failure" && loaded === null ? (
          <p className="text-[13px] text-muted-foreground" data-detail-missing="">
            This message is no longer available. It may have been moved or deleted in Mail.
          </p>
        ) : null}
        {loaded === null ? (
          <div className="min-h-16" />
        ) : (
          <>
            <MessageBody body={loaded.body} onLoadRemoteImages={() => allowRemoteImages(summary)} />
            <Attachments message={refOf(loaded.summary)} attachments={loaded.attachments} />
          </>
        )}
      </div>
    </article>
  );
}

function CollapsedMessage({
  summary,
  onExpand,
}: {
  readonly summary: MessageSummary;
  readonly onExpand: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onExpand}
      className="flex w-full items-center gap-3 px-6 py-3 text-left hover:bg-foreground/[0.025]"
      data-message-card="collapsed"
    >
      <Avatar address={summary.from} size="sm" />
      <span
        className={cn(
          "w-36 shrink-0 truncate text-[13px]",
          summary.isRead ? "font-medium" : "font-semibold",
        )}
      >
        {displayName(summary.from)}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
        {summary.snippet}
      </span>
      {summary.hasAttachments ? (
        <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" />
      ) : null}
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {formatListDate(summary.receivedAt)}
      </span>
    </button>
  );
}

/** The open message with the rest of its conversation, newest first. */
export function Conversation({ focus }: { readonly focus: MessageSummary }) {
  const conversation = useAtomValue(conversationFamily(focus.conversationId));
  const pending = useAtomValue(pendingActionsAtom);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set([focus.id]));
  const loadedAt = conversation._tag === "Success" ? conversation.timestamp : 0;
  const fromServer = conversation._tag === "Success" ? conversation.value.messages : [];
  const hasFocus = fromServer.some(
    (message) =>
      message.id === focus.id ||
      (message.key === focus.key && message.accountId === focus.accountId),
  );
  const messages = (hasFocus ? fromServer : [...fromServer, focus])
    .map((message) => applyPendingToSummary(message, pending, loadedAt))
    .toSorted((left, right) => (left.receivedAt < right.receivedAt ? 1 : -1));
  const current =
    messages.find(
      (message) =>
        message.id === focus.id ||
        (message.key === focus.key && message.accountId === focus.accountId),
    ) ?? focus;
  const flagged = current.isFlagged;
  function toggle(id: string, expand: boolean) {
    setExpandedIds((previous) => {
      const next = new Set(previous);
      if (expand) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-conversation={focus.conversationId}>
      <div className="px-6 pt-5 pb-1">
        <h2
          className="select-text font-semibold text-[19px] leading-snug tracking-tight"
          data-reader-subject=""
        >
          {focus.subject === "" ? "(No subject)" : focus.subject}
        </h2>
        <p className="mt-1 flex items-center gap-2 text-muted-foreground text-xs">
          {flagged ? (
            <span className="flex items-center gap-1 text-flag">
              <FlagIcon className="size-3 fill-current" /> Flagged
            </span>
          ) : null}
          {messages.length > 1 ? <span>{pluralize(messages.length, "message")}</span> : null}
        </p>
      </div>
      <div className="flex flex-col divide-y divide-border pb-10">
        {messages.map((message) => {
          const isFocus = message.id === current.id;
          const expanded = isFocus || expandedIds.has(message.id);
          return expanded ? (
            <ExpandedMessage
              key={message.id}
              summary={message}
              collapsible={!isFocus}
              onCollapse={() => toggle(message.id, false)}
            />
          ) : (
            <CollapsedMessage
              key={message.id}
              summary={message}
              onExpand={() => toggle(message.id, true)}
            />
          );
        })}
      </div>
    </div>
  );
}
