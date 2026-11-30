import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react";
import type { MessageSummary } from "@mailbridge/contracts";
import { Link } from "@tanstack/react-router";

import { cn, formatListDate } from "~/lib/utils";
import { messageListFamily } from "~/state/mail";
import { type MessageRefKey, type ScopeKey, messageRefKey } from "~/state/scopes";

import { ResultNotice } from "./ResultNotice";

function MessageRow(props: {
  readonly message: MessageSummary;
  readonly scopeKey: ScopeKey;
  readonly selected: boolean;
}) {
  const { message } = props;
  const refKey = messageRefKey({ id: message.id, key: message.key, mailboxId: message.mailboxId });
  return (
    <Link
      to="/"
      search={{ scope: props.scopeKey, message: refKey }}
      data-message-row=""
      className={cn(
        "block border-border border-b px-3 py-2 hover:bg-muted",
        props.selected && "bg-accent",
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className={cn("truncate text-sm", !message.isRead && "font-semibold")}>
          {message.isRead ? null : <span className="mr-1.5 text-primary">●</span>}
          {message.from.name ?? message.from.address}
        </span>
        <span className="shrink-0 text-muted-foreground text-xs">
          {message.isFlagged ? "⚑ " : null}
          {formatListDate(message.receivedAt)}
        </span>
      </div>
      <div className="truncate text-sm">{message.subject}</div>
      <div className="truncate text-muted-foreground text-xs">{message.snippet}</div>
    </Link>
  );
}

export function MessageListPane(props: {
  readonly scopeKey: ScopeKey;
  readonly selectedMessage: MessageRefKey | undefined;
}) {
  const page = useAtomValue(messageListFamily(props.scopeKey));
  if (page._tag !== "Success") return <ResultNotice result={page} />;
  if (page.value.messages.length === 0) {
    return <p className="p-3 text-muted-foreground text-sm">No messages.</p>;
  }
  return (
    <LegendList<MessageSummary>
      className="h-full"
      data={page.value.messages}
      keyExtractor={(message) => message.id}
      estimatedItemSize={68}
      extraData={props.selectedMessage}
      recycleItems={false}
      renderItem={({ item }) => (
        <MessageRow
          message={item}
          scopeKey={props.scopeKey}
          selected={
            props.selectedMessage ===
            messageRefKey({ id: item.id, key: item.key, mailboxId: item.mailboxId })
          }
        />
      )}
    />
  );
}
