import { useAtomValue } from "@effect/atom-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";

import { cn, formatCount } from "~/lib/utils";
import {
  type AccountEntry,
  type PlaceEntry,
  accountEntriesAtom,
  chooseAccount,
  goToPlace,
  placeEntriesAtom,
} from "~/state/places";
import { currentScopeAtom, locationOf } from "~/state/scopes";
import { accountsExpandedAtom, toggleAccountsExpanded } from "~/state/ui";

import { WindowBar } from "./WindowBar";

const ACCOUNTS_SHOWN = 4;

function PlaceRow({ entry, active }: { readonly entry: PlaceEntry; readonly active: boolean }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={() => goToPlace(entry.place)}
      className={cn(
        "flex h-place w-full shrink-0 items-center rounded-row px-3 text-left text-ui outline-none",
        active ? "bg-soft font-medium text-fg" : "text-icon hover:bg-faint",
      )}
      data-place={entry.place}
    >
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.count > 0 ? (
        <span className={cn("tabular font-normal", entry.countIsUnread ? "text-fg" : "text-muted")}>
          {formatCount(entry.count)}
        </span>
      ) : null}
    </button>
  );
}

function AccountRow({ entry, active }: { readonly entry: AccountEntry; readonly active: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => chooseAccount(entry.accountId)}
      className={cn(
        "flex h-account w-full shrink-0 items-center rounded-row px-3 text-left text-ui outline-none",
        active ? "bg-soft font-medium text-fg" : "text-secondary hover:bg-faint",
      )}
      data-account={entry.accountId}
    >
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.unread > 0 ? (
        <span className="tabular font-normal text-muted">{formatCount(entry.unread)}</span>
      ) : null}
    </button>
  );
}

function Accounts() {
  const entries = useAtomValue(accountEntriesAtom);
  const expanded = useAtomValue(accountsExpandedAtom);
  const location = locationOf(useAtomValue(currentScopeAtom));
  const activeAccount = location._tag === "place" ? location.accountId : null;
  if (entries.length < 2) return null;
  const activeIndex = entries.findIndex((entry) => entry.accountId === activeAccount);
  const keepsActiveInView = activeIndex >= ACCOUNTS_SHOWN;
  const shown = expanded ? entries : entries.slice(0, ACCOUNTS_SHOWN);
  const hidden = entries.length - ACCOUNTS_SHOWN;
  const activeOutside = !expanded && keepsActiveInView ? entries[activeIndex] : undefined;
  return (
    <nav aria-label="Accounts" className="flex min-h-0 flex-1 flex-col gap-0.5 pt-7">
      <h2 className="shrink-0 pb-1.5 pl-3 text-label text-muted">Accounts</h2>
      <div className="no-scrollbar flex min-h-0 flex-col gap-0.5 overflow-y-auto">
        {shown.map((entry) => (
          <AccountRow
            key={entry.accountId}
            entry={entry}
            active={entry.accountId === activeAccount}
          />
        ))}
        {activeOutside === undefined ? null : <AccountRow entry={activeOutside} active />}
        {hidden > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggleAccountsExpanded}
            className="flex h-account w-fit shrink-0 items-center gap-1 px-3 text-label text-muted outline-none hover:text-fg"
            data-more-accounts=""
          >
            {expanded ? "Fewer" : `${hidden} more`}
            {expanded ? (
              <ChevronUpIcon size={14} strokeWidth={2.2} aria-hidden="true" />
            ) : (
              <ChevronDownIcon size={14} strokeWidth={2.2} aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
    </nav>
  );
}

/** Places across every account, then the accounts that narrow them. Nothing else. */
export function Sidebar() {
  const entries = useAtomValue(placeEntriesAtom);
  const location = locationOf(useAtomValue(currentScopeAtom));
  const activePlace = location._tag === "place" ? location.place : null;
  return (
    <aside
      className="flex h-full w-sidebar shrink-0 flex-col border-r border-hairline px-3.5 pb-4"
      data-sidebar=""
    >
      <WindowBar placement="sidebar" />
      <nav aria-label="Places" className="flex shrink-0 flex-col gap-0.5 pt-6">
        {entries.map((entry) => (
          <PlaceRow key={entry.place} entry={entry} active={entry.place === activePlace} />
        ))}
      </nav>
      <Accounts />
    </aside>
  );
}
