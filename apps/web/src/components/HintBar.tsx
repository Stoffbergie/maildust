import { useAtomValue } from "@effect/atom-react";

import { MOD } from "~/commands";
import { pluralize } from "~/lib/utils";
import { socketStateAtom } from "~/rpc/connectionState";
import { controllerProblemAtom } from "~/state/actions";
import { draftsAtom } from "~/state/compose";
import { engineStatusAtom } from "~/state/mail";
import { isSearching, searchAtom } from "~/state/search";
import { readingAtom, resolvedSelectionAtom } from "~/state/selection";
import { goPrefixAtom } from "~/state/ui";

import { Keys } from "./ui/kbd";

interface Hint {
  readonly keys: ReadonlyArray<string>;
  readonly label: string;
}

const LIST_HINTS: ReadonlyArray<Hint> = [
  { keys: ["J", "K"], label: "move" },
  { keys: ["↩"], label: "open" },
  { keys: ["E"], label: "done" },
  { keys: ["#"], label: "trash" },
  { keys: ["S"], label: "flag" },
  { keys: ["R"], label: "reply" },
  { keys: ["C"], label: "write" },
  { keys: ["Tab"], label: "split" },
  { keys: ["/"], label: "search" },
  { keys: [MOD, "K"], label: "all commands" },
];

const READING_HINTS: ReadonlyArray<Hint> = [
  { keys: ["J", "K"], label: "next" },
  { keys: ["E"], label: "done" },
  { keys: ["R"], label: "reply" },
  { keys: ["↩"], label: "reply all" },
  { keys: ["F"], label: "forward" },
  { keys: ["S"], label: "flag" },
  { keys: ["⇧", "A–Z"], label: "type to reply" },
  { keys: ["Esc"], label: "back" },
];

const PICKED_HINTS: ReadonlyArray<Hint> = [
  { keys: ["E"], label: "done" },
  { keys: ["#"], label: "trash" },
  { keys: ["S"], label: "flag" },
  { keys: ["U"], label: "read" },
  { keys: ["V"], label: "move" },
  { keys: ["Esc"], label: "clear" },
];

const SEARCH_HINTS: ReadonlyArray<Hint> = [
  { keys: ["↓"], label: "results" },
  { keys: ["1–9"], label: "narrow" },
  { keys: ["↩"], label: "open" },
  { keys: ["/"], label: "edit" },
  { keys: ["Esc"], label: "close" },
];

const GO_HINTS: ReadonlyArray<Hint> = [
  { keys: ["I"], label: "Inbox" },
  { keys: ["F"], label: "Flagged" },
  { keys: ["D"], label: "Drafts" },
  { keys: ["S"], label: "Sent" },
  { keys: ["J"], label: "Junk" },
];

function useHints(): { readonly lead: string | null; readonly hints: ReadonlyArray<Hint> } {
  const goPrefix = useAtomValue(goPrefixAtom);
  const reading = useAtomValue(readingAtom);
  const search = useAtomValue(searchAtom);
  const picked = useAtomValue(resolvedSelectionAtom).picked.size;
  if (goPrefix) return { lead: "Go to", hints: GO_HINTS };
  if (picked > 0) return { lead: `${picked.toLocaleString()} selected`, hints: PICKED_HINTS };
  if (reading !== null) return { lead: null, hints: READING_HINTS };
  if (isSearching(search)) return { lead: null, hints: SEARCH_HINTS };
  return { lead: null, hints: LIST_HINTS };
}

/**
 * What needs the user's attention, or nothing. A healthy app says nothing here: only a lost
 * connection, Mail not running or not allowed, read-only mode, partial search, or a send on its
 * way earns a word.
 */
function useStatus(): { readonly label: string; readonly tone: "warn" | "quiet" } | null {
  const socket = useAtomValue(socketStateAtom);
  const status = useAtomValue(engineStatusAtom);
  const controllerProblem = useAtomValue(controllerProblemAtom);
  const search = useAtomValue(searchAtom);
  const drafts = useAtomValue(draftsAtom);
  if (socket === "reconnecting") return { label: "Reconnecting…", tone: "warn" };
  if (status._tag !== "Success") return null;
  const engine = status.value;
  if (!engine.mail.running) return { label: "Mail isn't running", tone: "warn" };
  if (controllerProblem === "automationDenied" || engine.automation === "denied") {
    return { label: "Mailbridge can't control Mail", tone: "warn" };
  }
  if (engine.mode === "readOnly") return { label: "Read-only: nothing changes or sends", tone: "warn" };
  const sending = drafts.filter(
    (draft) => draft.status._tag === "submitting" || draft.status._tag === "sending",
  ).length;
  if (sending > 0) return { label: `Sending ${pluralize(sending, "message")}…`, tone: "quiet" };
  if (isSearching(search) && engine.searchIndex.state === "building") {
    const { indexed, total } = engine.searchIndex;
    const percent = total === 0 ? 0 : Math.floor((indexed / total) * 100);
    return { label: `Message text ${percent}% indexed; results may be partial`, tone: "quiet" };
  }
  return null;
}

/** The quiet rail along the bottom: the shortcuts for what is on screen. */
export function HintBar() {
  const { lead, hints } = useHints();
  const status = useStatus();
  return (
    <footer
      className="flex h-[var(--hintbar-height)] shrink-0 items-center gap-5 border-hairline border-t px-6 text-[12.5px] text-muted-foreground"
      data-hint-bar=""
    >
      <div className="mx-auto flex w-full min-w-0 max-w-[1040px] items-center gap-5 overflow-hidden px-3">
        {lead === null ? null : <span className="shrink-0 font-medium text-foreground">{lead}</span>}
        {hints.map((hint) => (
          <span key={hint.label} className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <Keys keys={hint.keys} />
            {hint.label}
          </span>
        ))}
        <span className="min-w-0 flex-1" />
        {status === null ? null : (
          <span
            role="status"
            className={
              status.tone === "warn"
                ? "shrink-0 truncate font-medium text-warning-foreground"
                : "shrink-0 truncate"
            }
            data-status={status.tone}
          >
            {status.label}
          </span>
        )}
      </div>
    </footer>
  );
}
