import { createFileRoute } from "@tanstack/react-router";

import { MailShell } from "~/components/MailShell";
import { type MessageRefKey, type ScopeKey, UNIFIED_INBOX_KEY } from "~/state/scopes";

interface MailSearch {
  readonly scope?: ScopeKey;
  readonly message?: MessageRefKey;
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): MailSearch => ({
    ...(typeof search.scope === "string" ? { scope: search.scope } : {}),
    ...(typeof search.message === "string" ? { message: search.message } : {}),
  }),
  component: MailRoute,
});

function MailRoute() {
  const search = Route.useSearch();
  return <MailShell scopeKey={search.scope ?? UNIFIED_INBOX_KEY} messageRefKey={search.message} />;
}
