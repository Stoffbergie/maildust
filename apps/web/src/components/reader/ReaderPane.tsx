import { useAtomValue } from "@effect/atom-react";
import type { ConversationId, ConversationSummary } from "@maildust/contracts";
import {
  CheckIcon,
  EllipsisIcon,
  FlagIcon,
  ForwardIcon,
  ReplyAllIcon,
  ReplyIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { commandById, replyToFocused } from "~/commands";
import { displayName } from "~/lib/addresses";
import { isDesktop } from "~/lib/desktop";
import { cn } from "~/lib/utils";
import { isWindowHidden, subscribeWindowActivity } from "~/lib/windowActivity";
import {
  openMessageShownAsSent,
  plainReadingAtom,
  setHoveredLink,
  switchedLookAtom,
} from "~/state/messageView";
import { draftsForSource, unsentDraftsAtom } from "~/state/draftMarkers";
import { conversationDetailAtom, openLatestDetailAtom } from "~/state/openMessage";
import { visibleListFamily } from "~/state/lists";
import { mailboxes } from "~/state/mailData";
import { type ListKey, listSourceFromKey, locationOf, PLACE_NAMES } from "~/state/scopes";
import { conversationReadyAtom, lightEnoughToPrepareAtom } from "~/state/reader";
import { scheduledForSource, scheduledSendsAtom } from "~/state/scheduledSends";
import {
  acknowledgeOpenConversation,
  actOnRows,
  canSettleRows,
  currentListKeyAtom,
  openConversationAtom,
  resolvedSelectionAtom,
  targetListKeyOf,
  targetRowsOf,
  toggleFlagOnRows,
  toggleReadOnRows,
} from "~/state/selection";
import { attachmentPreviewAtom } from "~/state/attachments";
import { askToDelete } from "~/state/blocking";
import { askToUnsubscribe } from "~/state/unsubscribe";
import { openPalette } from "~/state/ui";

import { LazyMount, lazyNamed } from "../LazyMount";
import { Button } from "../ui/button";
import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";
import { Conversation } from "./Conversation";
import {
  type FrameSettlement,
  FrameSettlementContext,
  SETTLE_LIMIT_MILLIS,
} from "./frameSettlement";
import { LinkStatus } from "./LinkStatus";
import { SnoozeMenu } from "./SnoozeMenu";

const LazyAttachmentPreview = lazyNamed(
  () => import("./attachments/AttachmentPreview"),
  "AttachmentPreview",
);

function AttachmentPreviewSlot() {
  const preview = useAtomValue(attachmentPreviewAtom);
  return (
    <LazyMount active={preview !== null}>
      <LazyAttachmentPreview />
    </LazyMount>
  );
}

function MoreMenu({
  disabled,
  settling,
  unread,
}: {
  readonly disabled: boolean;
  readonly settling: boolean;
  readonly unread: boolean;
}) {
  const onceShown = (run: () => void) => () => {
    if (!settling) run();
  };
  const run = (id: string) => onceShown(() => commandById(id)?.run());
  const detail = useAtomValue(openLatestDetailAtom);
  const picked = useAtomValue(resolvedSelectionAtom).picked.size;
  const single = detail !== null && picked <= 1;
  const plainIds = useAtomValue(plainReadingAtom).ids;
  useAtomValue(switchedLookAtom);
  const shownAsSent = detail === null ? null : openMessageShownAsSent();
  return (
    <Menu>
      <Tooltip label="More">
        <MenuTrigger
          disabled={disabled}
          aria-label="More"
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-soft focus-visible:bg-soft active:[scale:var(--motion-press-icon-scale)] disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft"
        >
          <EllipsisIcon {...ICON} />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup>
        <MenuItem onClick={onceShown(toggleReadOnRows)}>
          {unread ? "Mark read" : "Mark unread"}
        </MenuItem>
        <MenuItem onClick={onceShown(() => openPalette("move"))}>Move to mailbox</MenuItem>
        <MenuItem onClick={run("junk")}>Move to Junk</MenuItem>
        {single ? (
          <MenuItem onClick={run("sweep-sender")}>
            <span
              className="min-w-0 truncate"
              title={`Settle everything from ${displayName(detail.summary.from)}`}
            >
              Settle everything from {displayName(detail.summary.from)}
            </span>
          </MenuItem>
        ) : null}
        {single && detail.body.html !== null ? (
          <MenuItem onClick={run("plain-reading")}>
            {plainIds.has(detail.summary.conversationId)
              ? "Show as designed"
              : "Read as plain text"}
          </MenuItem>
        ) : null}
        {single && shownAsSent !== null ? (
          <MenuItem onClick={run("switch-look")}>
            {shownAsSent ? "Match my theme" : "Show as sent"}
          </MenuItem>
        ) : null}
        {single && isDesktop() ? (
          <MenuItem onClick={run("copy-link")}>Copy link to this email</MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem onClick={onceShown(() => void askToDelete())}>Delete</MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The worded Unsubscribe, there only while the shown email offers a way to unsubscribe. */
function UnsubscribeButton({
  row,
  listKey,
  picked,
  onClick,
}: {
  readonly row: ConversationSummary | null;
  readonly listKey: ListKey;
  readonly picked: number;
  readonly onClick: () => void;
}) {
  const state = useAtomValue(conversationDetailAtom(row, listKey));
  if (state._tag !== "ready" || state.detail.unsubscribe === undefined || picked > 1) return null;
  return (
    <Button className="mx-0.5" onClick={onClick} data-unsubscribe-button="">
      Unsubscribe
    </Button>
  );
}

/**
 * The top line of the message pane: what to do with the conversation on the left, how to answer
 * it on the right. With several conversations picked, the left side acts on all of them.
 */
function Actions({
  row,
  listKey,
  settling,
}: {
  readonly row: ConversationSummary | null;
  readonly listKey: ListKey;
  /**
   * True while the pane still shows the conversation before the one just chosen. A click then
   * would land on a conversation the pane is not showing yet, so it does nothing.
   */
  readonly settling: boolean;
}) {
  const resolved = useAtomValue(resolvedSelectionAtom);
  const open = useAtomValue(openConversationAtom);
  const onScreenListKey = useAtomValue(currentListKeyAtom);
  const allMailboxes = useAtomValue(mailboxes.atom).value ?? [];
  const picked = resolved.picked.size;
  const targets = row === null && picked === 0 ? [] : targetRowsOf(resolved, open);
  const none = targets.length === 0;
  const canSettle = canSettleRows(
    targets,
    targetListKeyOf(resolved, open, onScreenListKey),
    allMailboxes,
  );
  const onceShown = (run: () => void) => () => {
    if (!settling) run();
  };
  const flagged = targets.length > 0 && targets.every((target) => target.isFlagged);
  const unread = targets.some((target) => target.unreadCount > 0);
  const canAnswer = targets.length === 1;
  return (
    <div
      className="app-drag flex h-topline shrink-0 items-center gap-0.5 px-actions pt-topline-pad"
      inert={settling}
      data-reader-actions=""
    >
      <IconButton
        label="Settle"
        disabled={none || !canSettle}
        onClick={onceShown(() => actOnRows({ _tag: "archive" }))}
      >
        <CheckIcon {...ICON} />
      </IconButton>
      <SnoozeMenu disabled={none} settling={settling} />
      <IconButton
        label={flagged ? "Unflag" : "Flag"}
        disabled={none}
        onClick={onceShown(toggleFlagOnRows)}
      >
        <FlagIcon {...ICON} className={flagged ? "fill-amber text-amber" : undefined} />
      </IconButton>
      <UnsubscribeButton
        row={row}
        listKey={listKey}
        picked={picked}
        onClick={onceShown(() => void askToUnsubscribe())}
      />
      <MoreMenu disabled={none} settling={settling} unread={unread} />
      {picked > 1 ? (
        <span
          className="tabular shrink-0 whitespace-nowrap pl-3 text-meta text-secondary"
          data-picked-count=""
        >
          {picked.toLocaleString()} selected
        </span>
      ) : null}
      <span className="flex-1" />
      <IconButton
        label="Reply"
        primary
        disabled={!canAnswer}
        onClick={onceShown(() => replyToFocused("reply", "asAsked"))}
      >
        <ReplyIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Reply all"
        disabled={!canAnswer}
        onClick={onceShown(() => replyToFocused("replyAll"))}
      >
        <ReplyAllIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Forward"
        disabled={!canAnswer}
        onClick={onceShown(() => replyToFocused("forward"))}
      >
        <ForwardIcon {...ICON} />
      </IconButton>
    </div>
  );
}

function emptyCopy(listKey: ListKey): { readonly title: string; readonly body: string } | null {
  const source = listSourceFromKey(listKey);
  if (source._tag === "search") {
    return { title: "Nothing matches", body: "Try fewer words, or take a narrowing away." };
  }
  const location = locationOf(source.scopeKey);
  if (location._tag === "mailbox")
    return { title: "Empty", body: "This mailbox has nothing in it." };
  switch (location.place) {
    case "inbox":
      return null;
    case "snoozed":
      return { title: "Nothing snoozed", body: "Snoozed mail waits here until its time." };
    case "flagged":
      return {
        title: "Nothing flagged",
        body: "Flag a conversation to keep it here until it is done.",
      };
    case "drafts":
      return { title: "No drafts", body: "Messages you start and keep for later wait here." };
    case "sent":
      return { title: "Nothing sent", body: "Mail you send appears here." };
    case "junk":
      return { title: "No junk", body: "Mail flagged as junk lands here." };
    default:
      return { title: "Empty", body: `${PLACE_NAMES[location.place]} has nothing in it.` };
  }
}

/**
 * What the pane says when the place is truly empty. Set in type, where the subject goes. Unsent
 * drafts and scheduled sends that lead the list count as something in it, so the pane stays quiet.
 */
function EmptyPlace({ listKey }: { readonly listKey: ListKey }) {
  const unsentDrafts = useAtomValue(unsentDraftsAtom);
  const scheduledSends = useAtomValue(scheduledSendsAtom);
  const source = listSourceFromKey(listKey);
  const leadingCount =
    draftsForSource(unsentDrafts, source).length +
    scheduledForSource(scheduledSends, source).length;
  const copy = emptyCopy(listKey);
  if (copy === null || leadingCount > 0) return null;
  return (
    <div className="flex flex-col gap-2" data-reader-empty="">
      <h2 className="text-balance text-subject text-fg">{copy.title}</h2>
      <p className="max-w-[46ch] text-pretty text-body text-secondary">{copy.body}</p>
    </div>
  );
}

/** How long a handoff lasts before the conversation still on screen shows it is on its way out. */
const OUTGOING_DIM_MILLIS = 150;
/** The keyboard's neighbours of the open conversation, prepared in full before they are asked for. */
/**
 * The conversations prepared in full besides the one on screen: the one below and the one above,
 * so moving with J and K shows a finished message at once. Everything further away is kept warm
 * as data, not as a laid-out view.
 */
const NEIGHBOUR_OFFSETS = [1, -1];

/** Runs once the browser has painted what is on screen now; returns a way to cancel it. */
function afterNextPaint(work: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(work, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

/** What a conversation in the pane is doing: being prepared, on screen, or on its way out. */
type LayerRole = "staged" | "shown" | "outgoing" | "fading";

/**
 * One conversation in the message pane: the one on screen, or one being prepared out of sight.
 * It says it has settled once its data has arrived and every open message in it has its body,
 * fonts, style sheets and first pictures, and takes that back while any of them starts again,
 * when its data is being fetched again, or when it leaves the pane.
 * A conversation shown before it settled, because the limit passed, is drawn as far as it got.
 */
const ConversationLayer = memo(function ConversationLayer({
  row,
  role,
  isNeighbour,
  listKey,
  onSettledChange,
  onScrolledChange,
}: {
  readonly row: ConversationSummary;
  /** The list it was opened from, or is next to in, whose copies it shows. */
  readonly listKey: ListKey;
  readonly role: LayerRole;
  /** Prepared only because it is next to the one opened, so laid out only if it is small. */
  readonly isNeighbour: boolean;
  readonly onSettledChange: (conversationId: ConversationId, settled: boolean) => void;
  readonly onScrolledChange: (conversationId: ConversationId, scrolled: boolean) => void;
}) {
  const isLight = useAtomValue(lightEnoughToPrepareAtom(isNeighbour ? row : null, listKey));
  const canLayOut = !isNeighbour || isLight;
  const ready = useAtomValue(conversationReadyAtom(row, listKey)) && canLayOut;
  const settling = useRef(0);
  const reported = useRef(false);
  const programmaticScrollAt = useRef(0);
  const [, setSettledCount] = useState(0);
  const [isSettled, setIsSettled] = useState(false);
  const { conversationId } = row;
  const visible = role !== "staged";
  const shown = useMemo(() => Promise.withResolvers<void>(), []);
  useEffect(() => {
    if (visible) shown.resolve();
  }, [visible, shown]);
  const settlement = useMemo<FrameSettlement>(
    () => ({
      whenShown: () => shown.promise,
      begin: () => {
        settling.current += 1;
        if (reported.current) {
          reported.current = false;
          setIsSettled(false);
          onSettledChange(conversationId, false);
        }
        let ended = false;
        return () => {
          if (ended) return;
          ended = true;
          settling.current -= 1;
          setSettledCount((count) => count + 1);
        };
      },
    }),
    [conversationId, onSettledChange, shown],
  );
  useEffect(() => {
    if (!ready && reported.current) {
      reported.current = false;
      setIsSettled(false);
      onSettledChange(conversationId, false);
      return;
    }
    if (!ready || reported.current || settling.current > 0) return;
    reported.current = true;
    setIsSettled(true);
    onSettledChange(conversationId, true);
  });
  useEffect(() => {
    return () => {
      onSettledChange(conversationId, false);
      onScrolledChange(conversationId, false);
    };
  }, [conversationId, onSettledChange, onScrolledChange]);
  const interactive = role === "shown";
  return (
    <div
      className={cn(
        "absolute inset-0 overflow-y-auto overscroll-contain px-reader pt-2.5 pb-6 [scrollbar-gutter:stable]",
        !visible && "pointer-events-none invisible",
        role === "fading" && "opacity-55",
      )}
      inert={!interactive}
      aria-hidden={!visible}
      data-reader-scroll=""
      data-staged={visible ? undefined : ""}
      data-settled={isSettled ? "" : undefined}
      data-role={role}
      onScroll={(event) => {
        onScrolledChange(conversationId, event.currentTarget.scrollTop > 4);
        if (!interactive || performance.now() - programmaticScrollAt.current < 150) return;
        acknowledgeOpenConversation(conversationId);
      }}
    >
      {(ready || visible) && canLayOut ? (
        <FrameSettlementContext value={settlement}>
          <Conversation
            row={row}
            listKey={listKey}
            onProgrammaticScroll={() => {
              programmaticScrollAt.current = performance.now();
            }}
          />
        </FrameSettlementContext>
      ) : null}
    </div>
  );
});

/** The conversations to keep mounted, in the order they were first mounted, so none is moved. */
function nextLayerIds(
  current: ReadonlyArray<ConversationId>,
  wanted: ReadonlyArray<ConversationId>,
): ReadonlyArray<ConversationId> {
  const kept = current.filter((id) => wanted.includes(id));
  const added = wanted.filter((id, index) => !kept.includes(id) && wanted.indexOf(id) === index);
  const next = [...kept, ...added];
  const unchanged =
    next.length === current.length && next.every((id, index) => id === current[index]);
  return unchanged ? current : next;
}

function neighboursOf(
  rows: ReadonlyArray<ConversationSummary>,
  row: ConversationSummary,
): ReadonlyArray<ConversationSummary> {
  const index = rows.findIndex((candidate) => candidate.conversationId === row.conversationId);
  if (index === -1) return [];
  return NEIGHBOUR_OFFSETS.map((offset) => rows[index + offset]).filter(
    (neighbour) => neighbour !== undefined,
  );
}

/**
 * The message pane. A newly opened conversation is prepared out of sight and replaces the shown
 * one once it has settled, or once the limit has passed, when it is shown as far as it got. While
 * it is prepared, the one still on screen takes no clicks, and after a moment it dims, so the pane
 * never seems to show the conversation the keyboard and the commands now act on. Once the shown
 * one has settled or passed the limit and has been painted, its neighbours in the list are
 * prepared the same way, so moving to one shows it at once. The pane is empty only when the list
 * it belongs to is ready and has nothing in it.
 */
export function ReaderPane() {
  const open = useAtomValue(openConversationAtom);
  const windowHidden = useSyncExternalStore(subscribeWindowActivity, isWindowHidden, () => false);
  const requested = open?.row ?? null;
  const listKey = useAtomValue(currentListKeyAtom);
  const openedFrom = open?.listKey ?? listKey;
  const list = useAtomValue(visibleListFamily(listKey));
  const rows = useAtomValue(resolvedSelectionAtom).rows;
  const ready = useAtomValue(conversationReadyAtom(requested, openedFrom));
  const [shown, setShown] = useState<ConversationSummary | null>(null);
  const [settledIds, setSettledIds] = useState<ReadonlySet<ConversationId>>(new Set());
  const [overdueId, setOverdueId] = useState<ConversationId | null>(null);
  const [dimmedId, setDimmedId] = useState<ConversationId | null>(null);
  const [layerIds, setLayerIds] = useState<ReadonlyArray<ConversationId>>([]);
  const [paintedId, setPaintedId] = useState<ConversationId | null>(null);
  const requestedId = requested?.conversationId ?? null;
  const listIsEmpty = list.status === "ready" && rows.length === 0;
  const empty = requested === null && listIsEmpty;
  if (empty && shown !== null) setShown(null);
  const isSameConversation = shown !== null && shown.conversationId === requestedId;
  const isOverdue = requestedId !== null && overdueId === requestedId;
  if (requested !== null && shown !== requested) {
    const hasSettled = ready && settledIds.has(requested.conversationId);
    if ((isSameConversation && ready) || hasSettled || isOverdue) setShown(requested);
  }

  useEffect(() => {
    setHoveredLink(null);
    if (requestedId === null) return;
    const overdue = setTimeout(() => setOverdueId(requestedId), SETTLE_LIMIT_MILLIS);
    const dim = setTimeout(() => setDimmedId(requestedId), OUTGOING_DIM_MILLIS);
    return () => {
      clearTimeout(overdue);
      clearTimeout(dim);
      setOverdueId(null);
      setDimmedId(null);
    };
  }, [requestedId]);

  const showing = empty ? null : shown;
  const handingOff = requested !== null && showing?.conversationId !== requestedId;
  const isShownRequested = showing !== null && showing.conversationId === requestedId;
  const shownIsDone = isShownRequested && (settledIds.has(showing.conversationId) || isOverdue);
  useEffect(() => {
    if (!shownIsDone || requestedId === null) return;
    return afterNextPaint(() => setPaintedId(requestedId));
  }, [shownIsDone, requestedId]);
  const canPrepareNeighbours = !windowHidden && shownIsDone && paintedId === requestedId;
  const neighbours =
    requested !== null && canPrepareNeighbours ? neighboursOf(rows, requested) : [];
  const wanted = [showing, requested, ...neighbours].filter((row) => row !== null);
  const nextIds = nextLayerIds(
    layerIds,
    wanted.map((row) => row.conversationId),
  );
  if (nextIds !== layerIds) setLayerIds(nextIds);
  const rowFor = (id: ConversationId) => wanted.find((row) => row.conversationId === id) ?? null;
  const roleOf = (id: ConversationId): LayerRole => {
    if (showing === null || showing.conversationId !== id) return "staged";
    if (!handingOff) return "shown";
    return dimmedId === requestedId ? "fading" : "outgoing";
  };
  const [scrolledIds, setScrolledIds] = useState<ReadonlySet<ConversationId>>(() => new Set());
  const markSettled = useCallback((conversationId: ConversationId, settled: boolean) => {
    setSettledIds((current) => {
      if (current.has(conversationId) === settled) return current;
      const next = new Set(current);
      if (settled) next.add(conversationId);
      else next.delete(conversationId);
      return next;
    });
  }, []);
  const markScrolled = useCallback((conversationId: ConversationId, scrolled: boolean) => {
    setScrolledIds((current) => {
      if (current.has(conversationId) === scrolled) return current;
      const next = new Set(current);
      if (scrolled) next.add(conversationId);
      else next.delete(conversationId);
      return next;
    });
  }, []);
  const showingScrolled = showing !== null && scrolledIds.has(showing.conversationId);

  return (
    <section
      aria-label="Message"
      className="reader-ground relative flex h-full min-w-0 flex-1 flex-col"
      data-reader={empty ? "empty" : "open"}
      data-workspace-area="conversation"
    >
      {empty ? (
        <div className="app-drag h-topline shrink-0" data-reader-actions="" />
      ) : (
        <Actions row={showing} listKey={openedFrom} settling={handingOff} />
      )}
      <div className="relative min-h-0 flex-1">
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-hairline transition-opacity duration-150",
            showingScrolled ? "opacity-100" : "opacity-0",
          )}
        />
        {empty ? (
          <div className="px-reader pt-2.5">
            <EmptyPlace listKey={listKey} />
          </div>
        ) : null}
        {layerIds.map((id) => {
          const row = rowFor(id);
          if (row === null) return null;
          return (
            <ConversationLayer
              key={id}
              row={row}
              role={roleOf(id)}
              isNeighbour={id !== requestedId && id !== showing?.conversationId}
              listKey={id === requestedId || id === showing?.conversationId ? openedFrom : listKey}
              onSettledChange={markSettled}
              onScrolledChange={markScrolled}
            />
          );
        })}
      </div>
      <AttachmentPreviewSlot />
      <LinkStatus />
    </section>
  );
}
