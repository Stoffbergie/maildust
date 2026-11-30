import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { Address, MessageAction, MessageDetail } from "@mailbridge/contracts";

import { actOnMessagesAtom, messageDetailFamily } from "~/state/mail";
import { type MessageRefKey, messageRefFromKey } from "~/state/scopes";

import { ResultNotice } from "./ResultNotice";
import { Button } from "./ui/button";

const DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatAddresses(addresses: ReadonlyArray<Address>): string {
  return addresses.map((address) => address.name ?? address.address).join(", ");
}

function MessageBody({ detail }: { readonly detail: MessageDetail }) {
  if (detail.body.html !== null) {
    return (
      <iframe
        title="Message body"
        sandbox=""
        srcDoc={detail.body.html}
        className="h-full w-full border-0 bg-white"
      />
    );
  }
  return <pre className="whitespace-pre-wrap p-4 font-sans text-sm">{detail.body.text ?? ""}</pre>;
}

function ReaderToolbar({
  detail,
  refKey,
}: {
  readonly detail: MessageDetail;
  readonly refKey: MessageRefKey;
}) {
  const act = useAtomSet(actOnMessagesAtom);
  const ref = messageRefFromKey(refKey);
  const run = (action: MessageAction) => act({ action, messages: [ref] });
  return (
    <div className="flex gap-1.5 border-border border-b p-2">
      <Button
        onClick={() => run(detail.summary.isRead ? { _tag: "markUnread" } : { _tag: "markRead" })}
      >
        {detail.summary.isRead ? "Mark unread" : "Mark read"}
      </Button>
      <Button onClick={() => run(detail.summary.isFlagged ? { _tag: "unflag" } : { _tag: "flag" })}>
        {detail.summary.isFlagged ? "Unflag" : "Flag"}
      </Button>
      <Button onClick={() => run({ _tag: "archive" })}>Archive</Button>
      <Button onClick={() => run({ _tag: "trash" })}>Trash</Button>
    </div>
  );
}

function Reader({ refKey }: { readonly refKey: MessageRefKey }) {
  const detail = useAtomValue(messageDetailFamily(refKey));
  if (detail._tag !== "Success") return <ResultNotice result={detail} />;
  const { summary } = detail.value;
  return (
    <article className="flex h-full flex-col" data-reader="">
      <ReaderToolbar detail={detail.value} refKey={refKey} />
      <header className="border-border border-b p-4">
        <h2 className="font-semibold text-lg">{summary.subject}</h2>
        <p className="text-sm">
          {summary.from.name ?? summary.from.address}{" "}
          <span className="text-muted-foreground">&lt;{summary.from.address}&gt;</span>
        </p>
        <p className="text-muted-foreground text-xs">
          To {formatAddresses(detail.value.to)} ·{" "}
          {DATE_TIME_FORMAT.format(new Date(summary.receivedAt))}
        </p>
        {detail.value.attachments.length > 0 ? (
          <p className="mt-1 text-muted-foreground text-xs">
            {detail.value.attachments.map((attachment) => attachment.fileName).join(", ")}
          </p>
        ) : null}
      </header>
      <div className="min-h-0 flex-1">
        <MessageBody detail={detail.value} />
      </div>
    </article>
  );
}

export function ReaderPane({ refKey }: { readonly refKey: MessageRefKey | undefined }) {
  if (refKey === undefined) {
    return <p className="p-4 text-muted-foreground text-sm">No message selected.</p>;
  }
  return <Reader refKey={refKey} />;
}
