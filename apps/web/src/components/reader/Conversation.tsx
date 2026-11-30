import { useAtomValue } from "@effect/atom-react";
import type { ConversationSummary, MessageDetail, MessageSummary } from "@mailbridge/contracts";
import { FlagIcon, PaperclipIcon } from "lucide-react";
import { useState } from "react";

import { replyToFocused } from "~/commands";
import { shortAccountNames } from "~/lib/accountNames";
import { displayName, formatAddress, hasAddress } from "~/lib/addresses";
import { cn, formatListDate, formatLongDate, pluralize } from "~/lib/utils";
import { draftsAtom, replyDraftFor } from "~/state/compose";
import { accounts } from "~/state/mailData";
import { applyPendingToSummary, pendingActionsAtom } from "~/state/pending";
import { conversationFamily, detailAtomFor } from "~/state/reader";
import { refOf } from "~/state/scopes";

import { ComposeForm } from "../compose/ComposeForm";
import { SenderAvatar } from "../SenderAvatar";
import { Keys } from "../ui/kbd";
import { Attachments } from "./Attachments";
import { MessageBody } from "./MessageBody";

function RecipientLine({ detail }: { readonly detail: MessageDetail }) {
  const [open, setOpen] = useState(false);
  const names = [...detail.to, ...detail.cc].map(displayName);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="max-w-full truncate text-left text-[13px] text-muted-foreground hover:text-foreground"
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
  if (detail.replyTo.length > 0) {
    rows.push(["Reply-To", detail.replyTo.map(formatAddress).join(", ")]);
  }
  rows.push(["Date", formatLongDate(detail.sentAt ?? detail.summary.receivedAt)]);
  return (
    <dl
      className="mt-1 grid select-text grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]"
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
  const detail = useAtomValue(detailAtomFor(summary));
  const loaded = detail._tag === "Success" ? detail.value : null;
  return (
    <article className="py-6" data-message-card="expanded" data-message-id={summary.id}>
      <header className="flex items-start gap-3">
        <SenderAvatar address={summary.from} size={28} />
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className={cn("flex items-baseline gap-2", collapsible && "cursor-pointer")}
            onClick={collapsible ? onCollapse : undefined}
          >
            <span className="min-w-0 truncate font-semibold">{displayName(summary.from)}</span>
            {hasAddress(summary.from) ? (
              <span className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:inline">
                {summary.from.address}
              </span>
            ) : null}
            <span className="ml-auto shrink-0 text-[13px] text-muted-foreground tabular-nums">
              {formatLongDate(loaded?.sentAt ?? summary.receivedAt)}
            </span>
          </div>
          {loaded === null ? <div className="h-5" /> : <RecipientLine detail={loaded} />}
        </div>
      </header>
      <div className="mt-4 pl-10">
        {detail._tag === "Failure" && loaded === null ? (
          <p className="text-[14px] text-muted-foreground" data-detail-missing="">
            This message is no longer here. It may have moved or been deleted in Mail.
          </p>
        ) : null}
        {loaded === null ? (
          <div className="min-h-16" />
        ) : (
          <>
            <MessageBody body={loaded.body} />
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
      className="-mx-3 flex h-11 w-[calc(100%+1.5rem)] items-center gap-3 rounded-lg px-3 text-left hover:bg-hover"
      data-message-card="collapsed"
    >
      <SenderAvatar address={summary.from} size={20} className="mx-1" />
      <span className={cn("w-40 shrink-0 truncate", !summary.isRead && "font-semibold")}>
        {displayName(summary.from)}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary.snippet}</span>
      {summary.hasAttachments ? (
        <PaperclipIcon aria-label="Has attachments" className="size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
      <span className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums">
        {formatListDate(summary.receivedAt)}
      </span>
    </button>
  );
}

function ReplyPrompt({ to }: { readonly to: MessageSummary }) {
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 border-hairline border-t pt-5 text-[13px] text-muted-foreground"
      data-reply-prompt=""
    >
      <button
        type="button"
        onClick={() => replyToFocused("reply")}
        className="flex h-9 min-w-0 flex-1 items-center gap-3 rounded-lg border border-hairline px-3 text-left text-[14px] hover:bg-hover"
      >
        <span className="min-w-0 flex-1 truncate">Reply to {displayName(to.from)}…</span>
        <Keys keys={["R"]} />
      </button>
      <span className="flex items-center gap-1.5">
        <Keys keys={["↩"]} /> reply all
      </span>
      <span className="flex items-center gap-1.5">
        <Keys keys={["F"]} /> forward
      </span>
    </div>
  );
}

function sameMessage(left: MessageSummary, right: MessageSummary): boolean {
  return left.id === right.id || (left.key === right.key && left.accountId === right.accountId);
}

/**
 * A conversation, oldest first, in the reading column. Earlier messages are one line each; the
 * newest and any unread are open. A reply being written sits at the bottom.
 */
export function Conversation({ row }: { readonly row: ConversationSummary }) {
  const conversation = useAtomValue(conversationFamily(row.conversationId));
  const pending = useAtomValue(pendingActionsAtom);
  const drafts = useAtomValue(draftsAtom);
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const loadedAt = conversation._tag === "Success" ? conversation.timestamp : 0;
  const fromServer = conversation._tag === "Success" ? conversation.value.messages : [];
  const focus = row.latest;
  const hasFocus = fromServer.some((message) => sameMessage(message, focus));
  const messages = (hasFocus ? fromServer : [...fromServer, focus])
    .map((message) => applyPendingToSummary(message, pending, loadedAt))
    .toSorted((left, right) => (left.receivedAt < right.receivedAt ? -1 : 1));
  const newest = messages.at(-1) ?? focus;
  const reply = replyDraftFor(drafts, row.conversationId);
  const accountName = shortAccountNames(everyAccount).get(focus.accountId);
  const flagged = messages.some((message) => message.isFlagged);

  function isOpen(message: MessageSummary): boolean {
    const choice = toggled.get(message.id);
    if (choice !== undefined) return choice;
    return message.id === newest.id || !message.isRead;
  }

  function toggle(id: string, open: boolean) {
    setToggled((previous) => new Map(previous).set(id, open));
  }

  return (
    <div className="mx-auto w-full max-w-[760px] px-6 pt-6 pb-24" data-conversation={row.conversationId}>
      <h2
        className="select-text text-balance font-semibold text-[26px] leading-[1.2] tracking-[-0.015em]"
        data-reader-subject=""
      >
        {focus.subject === "" ? "(No subject)" : focus.subject}
      </h2>
      <p className="mt-2 flex items-center gap-3 text-[13px] text-muted-foreground">
        {messages.length > 1 ? <span>{pluralize(messages.length, "message")}</span> : null}
        {everyAccount.length > 1 && accountName !== undefined ? <span>{accountName}</span> : null}
        {flagged ? (
          <span className="flex items-center gap-1 text-flag">
            <FlagIcon className="size-3.5 fill-current" /> Flagged
          </span>
        ) : null}
      </p>
      <div className="mt-4 flex flex-col">
        {messages.map((message) =>
          isOpen(message) ? (
            <ExpandedMessage
              key={message.id}
              summary={message}
              collapsible={message.id !== newest.id}
              onCollapse={() => toggle(message.id, false)}
            />
          ) : (
            <CollapsedMessage key={message.id} summary={message} onExpand={() => toggle(message.id, true)} />
          ),
        )}
      </div>
      {reply === undefined ? (
        <ReplyPrompt to={newest} />
      ) : (
        <div className="mt-2 border-hairline border-t pt-5" data-inline-reply="">
          <ComposeForm key={reply.id} draft={reply} variant="inline" />
        </div>
      )}
    </div>
  );
}
