import { useAtomValue } from "@effect/atom-react";
import { Popover } from "@base-ui/react/popover";
import type { Account, AccountId } from "@maildust/contracts";
import type { IdentityWarning } from "@maildust/shared/identityGuard";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { type ComposeDraft, chooseSender } from "~/state/compose";
import { accounts } from "~/state/mailData";
import { accountNamesAtom } from "~/state/places";
import { fromPickerAtom, setFromPicker } from "~/state/ui";

import { Tooltip } from "../ui/tooltip";
import { claimComposerEscape } from "./composerEscape";
import { FieldRow } from "./FieldRow";

interface IdentityOption {
  readonly id: string;
  readonly accountId: AccountId;
  readonly address: string;
  readonly label: string;
}

function identityOptions(
  everyAccount: ReadonlyArray<Account>,
  names: ReadonlyMap<AccountId, string>,
): ReadonlyArray<IdentityOption> {
  return everyAccount.flatMap((account) =>
    account.identities.map((identity) => ({
      id: `${account.id}:${identity.address}`,
      accountId: account.id,
      address: identity.address,
      label: names.get(account.id) ?? account.name,
    })),
  );
}

function matches(option: IdentityOption, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystack = `${option.label} ${option.address}`.toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

/** What the From line shows: what is typed to find an address, else the address in use. */
function FromValue({
  query,
  current,
}: {
  readonly query: string;
  readonly current: IdentityOption | undefined;
}) {
  if (query !== "") {
    return (
      <span className="truncate text-fg" data-from-query="">
        {query}
      </span>
    );
  }
  if (current === undefined) return <span className="text-secondary">Choose who it is from</span>;
  return (
    <>
      <span className="min-w-0 max-w-[55%] truncate text-fg">{current.label}</span>
      <span className="min-w-0 truncate text-secondary">{current.address}</span>
    </>
  );
}

/** The quiet line saying this From is not the one the user uses with these people, with the fix. */
function SenderWarning({
  warning,
  options,
  onUse,
}: {
  readonly warning: IdentityWarning;
  readonly options: ReadonlyArray<IdentityOption>;
  readonly onUse: (option: IdentityOption) => void;
}) {
  const usual = options.find(
    (option) =>
      option.address.toLowerCase() === warning.usual.address &&
      (warning.usual.accountId === null || option.accountId === warning.usual.accountId),
  );
  if (usual === undefined) return null;
  return (
    <Tooltip label={warning.message} side="top">
      <span
        className="ml-auto flex min-w-0 items-center gap-3 pl-3 text-label"
        data-sender-warning=""
      >
        <span className="min-w-0 truncate text-secondary">Usually from {usual.address}</span>
        <button
          type="button"
          onClick={() => onUse(usual)}
          className="shrink-0 rounded-button px-2 py-1 font-medium text-fg transition-[scale,background-color] duration-120 ease-(--ease-out-quick) hover:bg-chip focus-visible:bg-chip active:[scale:var(--motion-press-scale)]"
        >
          Use it
        </button>
      </span>
    </Tooltip>
  );
}

/**
 * Who the message is from, as a line of the composer. Opening it lists every address Mail sends
 * from, the current one checked; typing filters the list and the keyboard chooses.
 */
export function FromField({
  draft,
  warning,
}: {
  readonly draft: ComposeDraft;
  readonly warning: IdentityWarning | null;
}) {
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const names = useAtomValue(accountNamesAtom);
  const open = useAtomValue(fromPickerAtom) === draft.id;
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const anchor = useRef<HTMLSpanElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);
  const wasOpenRef = useRef(false);
  const options = identityOptions(everyAccount, names);
  const currentId =
    draft.accountId === null || draft.fromAddress === null
      ? null
      : `${draft.accountId}:${draft.fromAddress}`;
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setHighlight(
        Math.max(
          0,
          options.findIndex((option) => option.id === currentId),
        ),
      );
    }
  }
  const current = options.find((option) => option.id === currentId);
  const shown = options.filter((option) => matches(option, query));
  const active = Math.min(highlight, Math.max(0, shown.length - 1));
  const activeOption = shown[active]?.id ?? null;

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || activeOption === null) return;
    if (!justOpened && !keyboardNav.current) return;
    keyboardNav.current = false;
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-from-option="${CSS.escape(activeOption)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [open, activeOption]);

  function setOpen(next: boolean) {
    setFromPicker(next ? draft.id : null);
  }

  function choose(option: IdentityOption | undefined) {
    if (option === undefined) return;
    chooseSender(draft.id, option.accountId, option.address);
    setOpen(false);
  }

  return (
    <FieldRow label="From" data-from-field="">
      <Popover.Root
        open={open}
        onOpenChange={(next, details) => {
          if (!next && details.reason === "escape-key") claimComposerEscape(details.event);
          setOpen(next);
        }}
      >
        <Popover.Trigger
          className="flex h-8 min-w-0 items-center gap-3 rounded-button text-left"
          data-from-picker=""
        >
          <span ref={anchor} className="flex min-w-0 items-center gap-3">
            <FromValue query={open ? query : ""} current={current} />
          </span>
          <ChevronDownIcon size={14} strokeWidth={2.2} className="shrink-0 text-secondary" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchor}
            side="bottom"
            align="start"
            sideOffset={9}
            alignOffset={-13}
            className="z-[130]"
          >
            <Popover.Popup
              className="app-no-drag w-[min(372px,calc(100vw-32px))] origin-(--transform-origin) rounded-popover border border-popover-border bg-popover p-1 text-fg shadow-popover outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:duration-100 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none"
              finalFocus={false}
              data-from-list=""
            >
              <input
                autoFocus
                value={query}
                aria-label="Find who it is from"
                className="sr-only"
                onChange={(event) => {
                  keyboardNav.current = true;
                  setQuery(event.target.value);
                  setHighlight(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    keyboardNav.current = true;
                    setHighlight(Math.min(shown.length - 1, active + 1));
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    keyboardNav.current = true;
                    setHighlight(Math.max(0, active - 1));
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    choose(shown[active]);
                  }
                }}
              />
              <div
                ref={listboxRef}
                role="listbox"
                aria-label="Send from"
                className="flex max-h-80 flex-col gap-0.5 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
              >
                {shown.length === 0 ? (
                  <p className="flex h-option items-center px-3 text-secondary">
                    No address matches.
                  </p>
                ) : null}
                {shown.map((option, index) => (
                  <div
                    key={option.id}
                    role="option"
                    aria-selected={index === active}
                    aria-current={option.id === currentId || undefined}
                    data-from-option={option.id}
                    onPointerMove={() => {
                      keyboardNav.current = false;
                      if (index !== active) setHighlight(index);
                    }}
                    onClick={() => choose(option)}
                    className={cn(
                      "flex h-option shrink-0 items-center gap-2 rounded-clip pr-2.5 pl-3",
                      index === active && "bg-popover-chosen",
                    )}
                  >
                    <span className="min-w-0 max-w-[55%] truncate font-medium text-fg">
                      {option.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-icon">{option.address}</span>
                    {option.id === currentId ? (
                      <CheckIcon
                        size={15}
                        strokeWidth={2.2}
                        aria-label="Sending from this"
                        className="shrink-0 text-fg"
                      />
                    ) : null}
                  </div>
                ))}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {warning === null ? null : (
        <SenderWarning warning={warning} options={options} onUse={(option) => choose(option)} />
      )}
    </FieldRow>
  );
}
