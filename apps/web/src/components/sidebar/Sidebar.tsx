import type { AccountId } from "@maildust/contracts";
import { useAtomValue } from "@effect/atom-react";
import { ArrowUpCircleIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";

import { cn, formatCount } from "~/lib/utils";
import { appUpdateAtom, installAppUpdate } from "~/state/appUpdates";
import {
  type AccountEntry,
  type PlaceEntry,
  accountEntriesAtom,
  chooseAccount,
  goToPlace,
  placeEntriesAtom,
  renameAccount,
} from "~/state/places";
import { prefetchAccount, prefetchPlace, prefetchPlaces } from "~/state/prefetch";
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
      onPointerEnter={() => prefetchPlace(entry.place)}
      onFocus={() => prefetchPlace(entry.place)}
      className={cn(
        "flex h-place w-full shrink-0 items-center gap-2 rounded-row px-3 text-left text-ui",
        active ? "bg-soft font-medium text-fg" : "text-icon hover:bg-faint",
      )}
      data-place={entry.place}
    >
      <span className="min-w-0 flex-1 truncate">{entry.label}</span>
      {entry.count > 0 ? (
        <span
          className={cn(
            "tabular shrink-0 font-normal",
            entry.countIsUnread ? "text-fg" : "text-muted",
          )}
        >
          {formatCount(entry.count)}
        </span>
      ) : null}
    </button>
  );
}

function AccountNameField({
  entry,
  active,
  onDone,
}: {
  readonly entry: AccountEntry;
  readonly active: boolean;
  readonly onDone: () => void;
}) {
  return (
    <div
      className={cn(
        "flex h-account w-full shrink-0 items-center gap-2 rounded-row bg-soft px-3 text-ui text-fg",
        active && "font-medium",
      )}
      data-account={entry.accountId}
    >
      <input
        autoFocus
        defaultValue={entry.label}
        aria-label="Account name"
        spellCheck={false}
        autoComplete="off"
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") event.currentTarget.value = entry.label;
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
        onBlur={(event) => {
          const name = event.currentTarget.value;
          if (name.trim() !== entry.label) renameAccount(entry.accountId, name);
          onDone();
        }}
        className="min-w-0 flex-1 select-text bg-transparent outline-none"
      />
      {entry.unread > 0 ? (
        <span className="tabular shrink-0 font-normal text-muted">{formatCount(entry.unread)}</span>
      ) : null}
    </div>
  );
}

const ACTIVE_CLICK_DELAY_MILLIS = 200;

function AccountRow({
  entry,
  active,
  renaming,
  onClick,
  onRenameEnd,
}: {
  readonly entry: AccountEntry;
  readonly active: boolean;
  readonly renaming: boolean;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onRenameEnd: () => void;
}) {
  if (renaming) return <AccountNameField entry={entry} active={active} onDone={onRenameEnd} />;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      onPointerEnter={() => prefetchAccount(entry.accountId)}
      className={cn(
        "flex h-account w-full shrink-0 items-center gap-2 rounded-row px-3 text-left text-ui",
        active ? "bg-soft font-medium text-fg" : "text-secondary hover:bg-faint",
      )}
      data-account={entry.accountId}
    >
      <span className="min-w-0 flex-1 truncate" title={entry.label}>
        {entry.label}
      </span>
      {entry.unread > 0 ? (
        <span className="tabular shrink-0 font-normal text-muted">{formatCount(entry.unread)}</span>
      ) : null}
    </button>
  );
}

function Accounts() {
  const entries = useAtomValue(accountEntriesAtom);
  const expanded = useAtomValue(accountsExpandedAtom);
  const location = locationOf(useAtomValue(currentScopeAtom));
  const activeAccount = location._tag === "place" ? location.accountId : null;
  const [renamingAccount, setRenamingAccount] = useState<AccountId | null>(null);
  const firstClickAccount = useRef<AccountId | null>(null);
  const pendingToggle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(pendingToggle.current), []);
  if (entries.length < 2) return null;
  const activeIndex = entries.findIndex((entry) => entry.accountId === activeAccount);
  const keepsActiveInView = activeIndex >= ACCOUNTS_SHOWN;
  const shown = expanded ? entries : entries.slice(0, ACCOUNTS_SHOWN);
  const hidden = entries.length - ACCOUNTS_SHOWN;
  const activeOutside = !expanded && keepsActiveInView ? entries[activeIndex] : undefined;

  function onAccountClick(
    accountId: AccountId,
    active: boolean,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    clearTimeout(pendingToggle.current);
    pendingToggle.current = undefined;
    if (!active || event.detail === 0) {
      chooseAccount(accountId);
      return;
    }
    if (event.detail === 1) {
      pendingToggle.current = setTimeout(() => {
        pendingToggle.current = undefined;
        chooseAccount(accountId);
      }, ACTIVE_CLICK_DELAY_MILLIS);
    }
  }

  function renameOnSecondClick(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element) || event.target.closest("input") !== null) return;
    if (event.detail === 1) {
      const row = event.target.closest<HTMLElement>("[data-account]");
      const clicked = entries.find((entry) => entry.accountId === row?.dataset.account);
      firstClickAccount.current = clicked?.accountId ?? null;
      return;
    }
    const accountId = firstClickAccount.current;
    if (event.detail !== 2 || accountId === null) return;
    clearTimeout(pendingToggle.current);
    pendingToggle.current = undefined;
    event.stopPropagation();
    firstClickAccount.current = null;
    if (accountId !== activeAccount) chooseAccount(accountId);
    setRenamingAccount(accountId);
  }

  return (
    <nav aria-label="Accounts" className="flex min-h-0 flex-1 flex-col gap-0.5 pt-7">
      <h2 className="shrink-0 pb-1.5 pl-3 text-label text-muted">Accounts</h2>
      <div
        className="no-scrollbar flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain"
        onClickCapture={renameOnSecondClick}
      >
        {shown.map((entry) => {
          const isActive = entry.accountId === activeAccount;
          return (
            <AccountRow
              key={entry.accountId}
              entry={entry}
              active={isActive}
              renaming={entry.accountId === renamingAccount}
              onClick={(event) => onAccountClick(entry.accountId, isActive, event)}
              onRenameEnd={() => setRenamingAccount(null)}
            />
          );
        })}
        {activeOutside === undefined ? null : (
          <AccountRow
            entry={activeOutside}
            active
            renaming={activeOutside.accountId === renamingAccount}
            onClick={(event) => onAccountClick(activeOutside.accountId, true, event)}
            onRenameEnd={() => setRenamingAccount(null)}
          />
        )}
        {hidden > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggleAccountsExpanded}
            className="tabular flex h-account w-fit shrink-0 items-center gap-1 rounded-row px-3 text-label text-muted hover:text-fg"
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

function ReadyUpdateButton() {
  const state = useAtomValue(appUpdateAtom);
  if (state === null || state.status !== "downloaded") return null;
  const label =
    state.downloadedVersion === null
      ? "Restart to update"
      : `Update to v${state.downloadedVersion}`;
  return (
    <div className="shrink-0 pt-3">
      <button
        type="button"
        onClick={() => void installAppUpdate()}
        title="Restart Maildust to install the downloaded update"
        className="flex h-place w-full shrink-0 items-center gap-2 rounded-row bg-soft px-3 text-left text-ui font-medium text-fg hover:bg-faint"
        data-update-ready=""
      >
        <ArrowUpCircleIcon
          size={15}
          strokeWidth={2}
          className="shrink-0 text-fg"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    </div>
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
      onPointerEnter={prefetchPlaces}
      data-slot="sidebar"
    >
      <WindowBar placement="sidebar" />
      <nav aria-label="Places" className="flex shrink-0 flex-col gap-0.5 pt-6">
        {entries.map((entry) => (
          <PlaceRow key={entry.place} entry={entry} active={entry.place === activePlace} />
        ))}
      </nav>
      <Accounts />
      <ReadyUpdateButton />
    </aside>
  );
}
