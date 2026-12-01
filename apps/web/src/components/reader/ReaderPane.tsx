import { useAtomValue } from "@effect/atom-react";
import type { ConversationId, ConversationSummary } from "@mailbridge/contracts";
import {
  ArchiveIcon,
  EllipsisIcon,
  FlagIcon,
  ForwardIcon,
  MailIcon,
  MailOpenIcon,
  ReplyAllIcon,
  ReplyIcon,
  Trash2Icon,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { commandById, replyToFocused } from "~/commands";
import { displayName } from "~/lib/addresses";
import { isDesktop } from "~/lib/desktop";
import { cn } from "~/lib/utils";
import { openMessageShownAsSent, plainReadingAtom, switchedLookAtom } from "~/state/messageView";
import { openLatestDetailAtom } from "~/state/openMessage";
import { visibleListFamily } from "~/state/lists";
import { rowsInViewAtom } from "~/state/warming";
import { type ListKey, listSourceFromKey, locationOf, PLACE_NAMES } from "~/state/scopes";
import { conversationReadyAtom } from "~/state/reader";
import {
  acknowledgeOpenConversation,
  actOnRows,
  currentListKeyAtom,
  openConversationAtom,
  resolvedSelectionAtom,
  targetRows,
  toggleFlagOnRows,
  toggleReadOnRows,
} from "~/state/selection";
import { openPalette } from "~/state/ui";

import { ICON } from "../ui/icons";
import { IconButton } from "../ui/icon-button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip } from "../ui/tooltip";
import { Conversation } from "./Conversation";
import {
  type FrameSettlement,
  FrameSettlementContext,
  SETTLE_LIMIT_MILLIS,
} from "./frameSettlement";
import { LinkStatus } from "./LinkStatus";

function MoreMenu({
  disabled,
  settling,
}: {
  readonly disabled: boolean;
  readonly settling: boolean;
}) {
  const run = (id: string) => () => {
    if (!settling) commandById(id)?.run();
  };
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
          className="app-no-drag flex size-icon-button shrink-0 items-center justify-center rounded-button text-icon outline-none hover:bg-soft focus-visible:bg-soft disabled:pointer-events-none disabled:opacity-40 data-popup-open:bg-soft"
        >
          <EllipsisIcon {...ICON} />
        </MenuTrigger>
      </Tooltip>
      <MenuPopup>
        <MenuItem
          onClick={() => {
            if (!settling) openPalette("move");
          }}
        >
          Move to mailbox…
        </MenuItem>
        <MenuItem onClick={run("junk")}>Move to Junk</MenuItem>
        {single && detail.unsubscribe !== undefined ? (
          <MenuItem onClick={run("unsubscribe")}>Unsubscribe</MenuItem>
        ) : null}
        {single ? (
          <MenuItem onClick={run("sweep-sender")}>
            Archive everything from {displayName(detail.summary.from)}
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
      </MenuPopup>
    </Menu>
  );
}

/**
 * The top line of the message pane: what to do with the conversation on the left, how to answer
 * it on the right. With several conversations picked, the left side acts on all of them.
 */
function Actions({
  row,
  settling,
}: {
  readonly row: ConversationSummary | null;
  /**
   * True while the pane still shows the conversation before the one just chosen. A click then
   * would land on a conversation the pane is not showing yet, so it does nothing.
   */
  readonly settling: boolean;
}) {
  const picked = useAtomValue(resolvedSelectionAtom).picked.size;
  useAtomValue(openConversationAtom);
  const targets = row === null && picked === 0 ? [] : targetRows();
  const none = targets.length === 0;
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
        label="Archive"
        disabled={none}
        onClick={onceShown(() => actOnRows({ _tag: "archive" }))}
      >
        <ArchiveIcon {...ICON} />
      </IconButton>
      <IconButton
        label="Delete"
        disabled={none}
        onClick={onceShown(() => actOnRows({ _tag: "trash" }))}
      >
        <Trash2Icon {...ICON} />
      </IconButton>
      <IconButton
        label={flagged ? "Unflag" : "Flag"}
        disabled={none}
        onClick={onceShown(toggleFlagOnRows)}
      >
        <FlagIcon {...ICON} className={flagged ? "fill-amber text-amber" : undefined} />
      </IconButton>
      <IconButton
        label={unread ? "Mark read" : "Mark unread"}
        disabled={none}
        onClick={onceShown(toggleReadOnRows)}
      >
        {unread ? <MailOpenIcon {...ICON} /> : <MailIcon {...ICON} />}
      </IconButton>
      <MoreMenu disabled={none} settling={settling} />
      {picked > 1 ? (
        <span className="tabular pl-3 text-meta text-secondary" data-picked-count="">
          {picked} selected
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

function emptyCopy(listKey: ListKey): { readonly title: string; readonly body: string } {
  const source = listSourceFromKey(listKey);
  if (source._tag === "search") {
    return { title: "Nothing matches", body: "Try fewer words, or take a narrowing away." };
  }
  const location = locationOf(source.scopeKey);
  if (location._tag === "mailbox")
    return { title: "Empty", body: "This mailbox has nothing in it." };
  switch (location.place) {
    case "inbox":
      return { title: "All done", body: "Your inbox is empty. New mail appears here on its own." };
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

/** The one time no message is open: the place is truly empty. Set in type, where the subject goes. */
function EmptyPlace({ listKey }: { readonly listKey: ListKey }) {
  const copy = emptyCopy(listKey);
  return (
    <div className="flex flex-col gap-2" data-reader-empty="">
      <h2 className="text-subject text-fg">{copy.title}</h2>
      <p className="max-w-[46ch] text-body text-secondary">{copy.body}</p>
    </div>
  );
}

/** How long a handoff lasts before the conversation still on screen shows it is on its way out. */
const OUTGOING_DIM_MILLIS = 150;
/** The keyboard's neighbours of the open conversation, prepared in full before they are asked for. */
/**
 * How many conversations besides the one on screen are prepared in full, so opening one shows it
 * at once: the two neighbours, then the rows on screen nearest the open one. Each costs about
 * 5 MB and loads its pictures, so the set stops at what a screen of the list holds.
 */
const MAX_PREPARED = 16;
/** The neighbours are prepared straight away; every further row waits for an idle moment. */
const NEIGHBOURS_FIRST = 2;
const IDLE_TIMEOUT_MILLIS = 1_000;

function whenIdle(work: () => void): number {
  if (typeof window.requestIdleCallback === "function") {
    return window.requestIdleCallback(work, { timeout: IDLE_TIMEOUT_MILLIS });
  }
  return window.setTimeout(work, 50);
}

function cancelIdle(handle: number) {
  if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(handle);
  else window.clearTimeout(handle);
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
  onSettledChange,
}: {
  readonly row: ConversationSummary;
  readonly role: LayerRole;
  readonly onSettledChange: (conversationId: ConversationId, settled: boolean) => void;
}) {
  const ready = useAtomValue(conversationReadyAtom(row));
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
  useEffect(() => () => onSettledChange(conversationId, false), [conversationId, onSettledChange]);
  const interactive = role === "shown";
  return (
    <div
      className={cn(
        "absolute inset-0 overflow-y-auto px-reader pt-2.5 pb-6",
        !visible && "pointer-events-none invisible",
        role === "fading" && "opacity-55",
      )}
      inert={!interactive}
      aria-hidden={!visible}
      data-reader-scroll=""
      data-staged={visible ? undefined : ""}
      data-settled={isSettled ? "" : undefined}
      data-role={role}
      onScroll={() => {
        if (!interactive || performance.now() - programmaticScrollAt.current < 150) return;
        acknowledgeOpenConversation(conversationId);
      }}
    >
      {ready || visible ? (
        <FrameSettlementContext value={settlement}>
          <Conversation
            row={row}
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

/**
 * The conversations to prepare around the open one, nearest first: its two neighbours, then the
 * rows on screen. Each is added only once every nearer one has settled, one at a time.
 */
function preparedAround(
  rows: ReadonlyArray<ConversationSummary>,
  row: ConversationSummary,
  settledIds: ReadonlySet<ConversationId>,
  inView: ReadonlyArray<string>,
  allowed: number,
): ReadonlyArray<ConversationSummary> {
  const index = rows.findIndex((candidate) => candidate.conversationId === row.conversationId);
  if (index === -1) return [];
  const distance = (candidate: number) => Math.abs(candidate - index);
  const onScreen = rows
    .map((candidate, at) => ({ candidate, at }))
    .filter(({ candidate, at }) => at !== index && inView.includes(candidate.conversationId))
    .toSorted((left, right) => distance(left.at) - distance(right.at))
    .map(({ candidate }) => candidate);
  const neighbours = [rows[index + 1], rows[index - 1]].filter((near) => near !== undefined);
  const ordered = [
    ...neighbours,
    ...onScreen.filter((candidate) => !neighbours.includes(candidate)),
  ];
  const prepared: Array<ConversationSummary> = [];
  for (const near of ordered.slice(0, Math.min(allowed, MAX_PREPARED))) {
    prepared.push(near);
    if (!settledIds.has(near.conversationId)) break;
  }
  return prepared;
}

/**
 * The message pane. A newly opened conversation is prepared out of sight and replaces the shown
 * one once it has settled, or once the limit has passed, when it is shown as far as it got. While
 * it is prepared, the one still on screen takes no clicks, and after a moment it dims, so the pane
 * never seems to show the conversation the keyboard and the commands now act on. Once the shown
 * one has settled or passed the limit, its neighbours in the list are prepared the same way, so
 * moving to one shows it at once. The pane is empty only when the list it belongs to is ready and
 * has nothing in it.
 */
export function ReaderPane() {
  const requested = useAtomValue(openConversationAtom)?.row ?? null;
  const listKey = useAtomValue(currentListKeyAtom);
  const list = useAtomValue(visibleListFamily(listKey));
  const rows = useAtomValue(resolvedSelectionAtom).rows;
  const rowsInView = useAtomValue(rowsInViewAtom);
  const ready = useAtomValue(conversationReadyAtom(requested));
  const [shown, setShown] = useState<ConversationSummary | null>(null);
  const [settledIds, setSettledIds] = useState<ReadonlySet<ConversationId>>(new Set());
  const [overdueId, setOverdueId] = useState<ConversationId | null>(null);
  const [dimmedId, setDimmedId] = useState<ConversationId | null>(null);
  const [layerIds, setLayerIds] = useState<ReadonlyArray<ConversationId>>([]);
  const [allowance, setAllowance] = useState<{
    readonly forId: ConversationId | null;
    readonly count: number;
  }>({ forId: null, count: NEIGHBOURS_FIRST });
  const requestedId = requested?.conversationId ?? null;
  const listIsEmpty = list.status === "ready" && list.rows.length === 0;
  const empty = requested === null && listIsEmpty;
  if (empty && shown !== null) setShown(null);
  const isSameConversation = shown !== null && shown.conversationId === requestedId;
  const isOverdue = requestedId !== null && overdueId === requestedId;
  if (requested !== null && shown !== requested) {
    const hasSettled = ready && settledIds.has(requested.conversationId);
    if ((isSameConversation && ready) || hasSettled || isOverdue) setShown(requested);
  }

  useEffect(() => {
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
  const preparedAllowed = allowance.forId === requestedId ? allowance.count : NEIGHBOURS_FIRST;
  const neighbours =
    requested !== null && shownIsDone
      ? preparedAround(rows, requested, settledIds, rowsInView, preparedAllowed)
      : [];
  const allPreparedSettled = neighbours.every((near) => settledIds.has(near.conversationId));
  const canPrepareMore = shownIsDone && allPreparedSettled && neighbours.length >= preparedAllowed;
  useEffect(() => {
    if (!canPrepareMore || preparedAllowed >= MAX_PREPARED) return;
    const next = { forId: requestedId, count: preparedAllowed + 1 };
    const handle = whenIdle(() => setAllowance(next));
    return () => cancelIdle(handle);
  }, [canPrepareMore, preparedAllowed, requestedId]);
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
  const markSettled = useCallback((conversationId: ConversationId, settled: boolean) => {
    setSettledIds((current) => {
      if (current.has(conversationId) === settled) return current;
      const next = new Set(current);
      if (settled) next.add(conversationId);
      else next.delete(conversationId);
      return next;
    });
  }, []);

  return (
    <section
      aria-label="Message"
      className="relative flex h-full min-w-0 flex-1 flex-col"
      data-reader={empty ? "empty" : "open"}
    >
      <Actions row={showing} settling={handingOff} />
      <div className="relative min-h-0 flex-1">
        {empty ? (
          <div className="px-reader pt-2.5">
            <EmptyPlace listKey={listKey} />
          </div>
        ) : null}
        {layerIds.map((id) => {
          const row = rowFor(id);
          if (row === null) return null;
          return (
            <ConversationLayer key={id} row={row} role={roleOf(id)} onSettledChange={markSettled} />
          );
        })}
      </div>
      <LinkStatus />
    </section>
  );
}
