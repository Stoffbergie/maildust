import type { MessageRefKey, ScopeKey } from "~/state/scopes";

import { MailboxPane } from "./MailboxPane";
import { MessageListPane } from "./MessageListPane";
import { ReaderPane } from "./ReaderPane";
import { StatusBar } from "./StatusBar";

export function MailShell(props: {
  readonly scopeKey: ScopeKey;
  readonly messageRefKey: MessageRefKey | undefined;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="grid min-h-0 flex-1 grid-cols-[220px_360px_1fr]">
        <aside className="min-h-0 border-border border-r" data-pane="mailboxes">
          <MailboxPane selectedScope={props.scopeKey} />
        </aside>
        <section className="min-h-0 border-border border-r" data-pane="messages">
          <MessageListPane scopeKey={props.scopeKey} selectedMessage={props.messageRefKey} />
        </section>
        <section className="min-h-0" data-pane="reader">
          <ReaderPane refKey={props.messageRefKey} />
        </section>
      </div>
      <StatusBar />
    </div>
  );
}
