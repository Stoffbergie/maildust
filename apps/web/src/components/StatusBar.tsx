import { useAtomValue } from "@effect/atom-react";

import { engineStatusAtom, mailChangesAtom } from "~/state/mail";

export function StatusBar() {
  const status = useAtomValue(engineStatusAtom);
  const latestChange = useAtomValue(mailChangesAtom);
  const storeLabel =
    status._tag === "Success"
      ? status.value.store._tag === "readable"
        ? "Mail store readable"
        : `Mail store unavailable: ${status.value.store.reason}`
      : "Connecting…";
  const mailLabel =
    status._tag === "Success" && status.value.mail.running ? "Mail running" : "Mail not running";
  const changeLabel =
    latestChange._tag === "Success" ? `change ${latestChange.value.sequence}` : "no changes yet";
  return (
    <footer
      className="flex gap-4 border-border border-t px-3 py-1 text-muted-foreground text-xs"
      data-status-bar=""
    >
      <span>{storeLabel}</span>
      <span>{mailLabel}</span>
      <span data-change-sequence="">{changeLabel}</span>
    </footer>
  );
}
