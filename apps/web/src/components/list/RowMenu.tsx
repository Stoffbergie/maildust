import { useAtomValue } from "@effect/atom-react";
import type { ConversationId, ConversationSummary, ScheduledSend } from "@maildust/contracts";
import { useState } from "react";
import type * as React from "react";

import { askToDelete } from "~/state/blocking";
import {
  type ComposeDraft,
  cancelScheduledAndReopen,
  discardDraft,
  reopenDraft,
  sendScheduledNow,
} from "~/state/compose";
import { mailboxes } from "~/state/mailData";
import { detailAtomFor } from "~/state/reader";
import { cancelScheduledOnly } from "~/state/scheduledSends";
import { actOnRows, canSettleRows, currentListKeyAtom } from "~/state/selection";
import { openPalette } from "~/state/ui";
import { askToUnsubscribeFrom } from "~/state/unsubscribe";

import { ContextMenu, ContextMenuTrigger, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";

export type RowMenuTarget =
  | {
      readonly open: boolean;
      readonly kind: "rows";
      readonly rows: ReadonlyArray<ConversationSummary>;
    }
  | { readonly open: boolean; readonly kind: "draft"; readonly draft: ComposeDraft }
  | { readonly open: boolean; readonly kind: "scheduled"; readonly item: ScheduledSend };

export const CLOSED_ROW_MENU: RowMenuTarget = { open: false, kind: "rows", rows: [] };

function clickedRow(
  target: EventTarget,
  listRows: ReadonlyArray<ConversationSummary>,
): ConversationSummary | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>("[data-conversation-id]");
  const conversationId = element?.dataset.conversationId;
  if (conversationId === undefined) return undefined;
  return listRows.find((row) => row.conversationId === conversationId);
}

function clickedDraft(
  target: EventTarget,
  drafts: ReadonlyArray<ComposeDraft>,
): ComposeDraft | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>("[data-draft-id]");
  const draftId = element?.dataset.draftId;
  if (draftId === undefined) return undefined;
  return drafts.find((draft) => draft.id === draftId);
}

function clickedScheduled(
  target: EventTarget,
  scheduled: ReadonlyArray<ScheduledSend>,
): ScheduledSend | undefined {
  if (!(target instanceof Element)) return undefined;
  const element = target.closest<HTMLElement>("[data-scheduled-id]");
  const scheduledId = element?.dataset.scheduledId;
  if (scheduledId === undefined) return undefined;
  return scheduled.find((item) => item.id === scheduledId);
}

function rowsActedOn(
  clicked: ConversationSummary,
  listRows: ReadonlyArray<ConversationSummary>,
  picked: ReadonlySet<ConversationId> | null,
): ReadonlyArray<ConversationSummary> {
  if (picked === null || !picked.has(clicked.conversationId)) return [clicked];
  return listRows.filter((row) => picked.has(row.conversationId));
}

function UnsubscribeItem({ row }: { readonly row: ConversationSummary }) {
  const detail = useAtomValue(detailAtomFor(row.latest));
  const [loadingAtOpen] = useState(detail._tag === "Initial");
  const offered = detail._tag === "Success" && detail.value.unsubscribe !== undefined;
  if (!offered && !loadingAtOpen) return null;
  return (
    <MenuItem
      disabled={!offered}
      onClick={() => {
        if (detail._tag === "Success") void askToUnsubscribeFrom(row, detail.value);
      }}
    >
      Unsubscribe
    </MenuItem>
  );
}

function RowMenuItems({ rows }: { readonly rows: ReadonlyArray<ConversationSummary> }) {
  const listKey = useAtomValue(currentListKeyAtom);
  const allMailboxes = useAtomValue(mailboxes.atom).value ?? [];
  const canSettle = canSettleRows(rows, listKey, allMailboxes);
  const anyUnflagged = rows.some((row) => !row.isFlagged);
  const anyUnread = rows.some((row) => row.unreadCount > 0);
  const onlyRow = rows.length === 1 ? rows[0] : undefined;
  return (
    <>
      <MenuItem disabled={!canSettle} onClick={() => actOnRows({ _tag: "archive" }, rows)}>
        Settle
      </MenuItem>
      <MenuItem onClick={() => openPalette("move", rows)}>Move to mailbox…</MenuItem>
      {onlyRow === undefined ? null : (
        <UnsubscribeItem key={onlyRow.conversationId} row={onlyRow} />
      )}
      <MenuItem onClick={() => actOnRows({ _tag: anyUnflagged ? "flag" : "unflag" }, rows)}>
        {anyUnflagged ? "Flag" : "Unflag"}
      </MenuItem>
      <MenuItem onClick={() => actOnRows({ _tag: anyUnread ? "markRead" : "markUnread" }, rows)}>
        {anyUnread ? "Mark read" : "Mark unread"}
      </MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => void askToDelete(rows)}>Delete</MenuItem>
    </>
  );
}

function DraftMenuItems({ draft }: { readonly draft: ComposeDraft }) {
  return (
    <>
      <MenuItem onClick={() => reopenDraft(draft.id)}>Continue draft</MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => discardDraft(draft.id)}>Discard draft</MenuItem>
    </>
  );
}

function ScheduledMenuItems({ item }: { readonly item: ScheduledSend }) {
  return (
    <>
      <MenuItem onClick={() => void cancelScheduledAndReopen(item.id)}>
        Edit and cancel schedule
      </MenuItem>
      <MenuItem onClick={() => void sendScheduledNow(item)}>Send now</MenuItem>
      <MenuSeparator />
      <MenuItem onClick={() => void cancelScheduledOnly(item.id)}>Cancel send</MenuItem>
    </>
  );
}

export function RowMenu({
  listRows,
  drafts,
  scheduled,
  picked,
  target,
  onTargetChange,
  children,
}: {
  readonly listRows: ReadonlyArray<ConversationSummary>;
  readonly drafts: ReadonlyArray<ComposeDraft>;
  readonly scheduled: ReadonlyArray<ScheduledSend>;
  readonly picked: ReadonlySet<ConversationId> | null;
  readonly target: RowMenuTarget;
  readonly onTargetChange: React.Dispatch<React.SetStateAction<RowMenuTarget>>;
  readonly children: React.ReactElement;
}) {
  let menuContent: React.ReactNode;
  if (target.kind === "draft") menuContent = <DraftMenuItems draft={target.draft} />;
  else if (target.kind === "scheduled") menuContent = <ScheduledMenuItems item={target.item} />;
  else menuContent = <RowMenuItems rows={target.rows} />;
  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) onTargetChange((current) => ({ ...current, open: false }));
      }}
    >
      <ContextMenuTrigger
        render={children}
        onContextMenu={(event) => {
          const scheduledItem = clickedScheduled(event.target, scheduled);
          if (scheduledItem !== undefined) {
            onTargetChange({ open: true, kind: "scheduled", item: scheduledItem });
            return;
          }
          const draft = clickedDraft(event.target, drafts);
          if (draft !== undefined) {
            onTargetChange({ open: true, kind: "draft", draft });
            return;
          }
          const row = clickedRow(event.target, listRows);
          if (row === undefined) {
            event.preventBaseUIHandler();
            return;
          }
          onTargetChange({ open: true, kind: "rows", rows: rowsActedOn(row, listRows, picked) });
        }}
      />
      <MenuPopup data-row-menu="">{menuContent}</MenuPopup>
    </ContextMenu>
  );
}
