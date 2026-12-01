import { useAtomValue } from "@effect/atom-react";
import type { ConversationSummary } from "@mailbridge/contracts";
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
import { useRef, useState } from "react";

import { commandById, replyToFocused } from "~/commands";
import { displayName } from "~/lib/addresses";
import { isDesktop } from "~/lib/desktop";
import { isDesignedHtml } from "~/lib/html";
import { originalDesignAtom, plainReadingAtom } from "~/state/messageView";
import { openLatestDetailAtom } from "~/state/openMessage";
import { visibleListFamily } from "~/state/lists";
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
  const originalIds = useAtomValue(originalDesignAtom).ids;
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
        {single && detail.body.html !== null && isDesignedHtml(detail.body.html) ? (
          <MenuItem onClick={run("original-design")}>
            {originalIds.has(detail.summary.conversationId)
              ? "Match my theme"
              : "Show original colours"}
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

/**
 * The message pane. A newly opened conversation replaces the shown one only once it can be drawn
 * whole, so moving on never shows a half-built page. The pane is empty only when the list it
 * belongs to is ready and has nothing in it.
 */
export function ReaderPane() {
  const open = useAtomValue(openConversationAtom);
  const requested = open?.row ?? null;
  const listKey = useAtomValue(currentListKeyAtom);
  const openedFrom = open?.listKey ?? listKey;
  const list = useAtomValue(visibleListFamily(listKey));
  const ready = useAtomValue(conversationReadyAtom(requested, openedFrom));
  const [shown, setShown] = useState<ConversationSummary | null>(requested);
  const programmaticScrollAt = useRef(0);
  if (requested !== null && ready && shown !== requested) setShown(requested);
  const listIsEmpty = list.status === "ready" && list.rows.length === 0;
  const empty = requested === null && listIsEmpty;
  const showing = empty ? null : shown;
  return (
    <section
      aria-label="Message"
      className="reader-ground relative flex h-full min-w-0 flex-1 flex-col"
      data-reader={empty ? "empty" : "open"}
    >
      <Actions row={showing} settling={requested !== null && shown !== requested} />
      <div
        key={showing?.conversationId ?? "empty"}
        className="min-h-0 flex-1 overflow-y-auto px-reader pt-2.5 pb-6"
        data-reader-scroll=""
        onScroll={() => {
          if (performance.now() - programmaticScrollAt.current < 150) return;
          acknowledgeOpenConversation();
        }}
      >
        {empty ? <EmptyPlace listKey={listKey} /> : null}
        {showing === null ? null : (
          <Conversation
            key={showing.conversationId}
            row={showing}
            listKey={openedFrom}
            onProgrammaticScroll={() => {
              programmaticScrollAt.current = performance.now();
            }}
          />
        )}
      </div>
      <LinkStatus />
    </section>
  );
}
