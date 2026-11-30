import { useAtomValue } from "@effect/atom-react";
import { Popover } from "@base-ui/react/popover";
import type { Account, AccountId, SendingIdentity } from "@mailbridge/contracts";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";

import { MOD } from "~/commands";
import { shortAccountNames } from "~/lib/accountNames";
import { cn } from "~/lib/utils";
import { type ComposeDraft, chooseSender } from "~/state/compose";
import { accounts } from "~/state/mailData";
import { fromPickerAtom, setFromPicker } from "~/state/ui";

import { Keys } from "../ui/kbd";

interface IdentityOption {
  readonly id: string;
  readonly accountId: AccountId;
  readonly identity: SendingIdentity;
  readonly accountLabel: string;
}

function identityOptions(everyAccount: ReadonlyArray<Account>): ReadonlyArray<IdentityOption> {
  const names = shortAccountNames(everyAccount);
  return everyAccount.flatMap((account) =>
    account.identities.map((identity) => ({
      id: `${account.id}:${identity.address}`,
      accountId: account.id,
      identity,
      accountLabel: names.get(account.id) ?? account.name,
    })),
  );
}

function matches(option: IdentityOption, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const haystack =
    `${option.identity.name ?? ""} ${option.identity.address} ${option.accountLabel}`.toLowerCase();
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

function IdentityText({ identity }: { readonly identity: SendingIdentity }) {
  if (identity.name === null) return <span className="truncate">{identity.address}</span>;
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="shrink-0 font-medium">{identity.name}</span>
      <span className="min-w-0 truncate">{identity.address}</span>
    </span>
  );
}

function PickerList({
  options,
  currentId,
  onChoose,
}: {
  readonly options: ReadonlyArray<IdentityOption>;
  readonly currentId: string | null;
  readonly onChoose: (option: IdentityOption) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = options.filter((option) => matches(option, query));
  const startIndex = Math.max(
    0,
    shown.findIndex((option) => option.id === currentId),
  );
  const [highlight, setHighlight] = useState(startIndex);
  const active = Math.min(highlight, shown.length - 1);
  return (
    <div className="flex flex-col" data-from-list="">
      <input
        autoFocus
        value={query}
        aria-label="Find a sender"
        placeholder="Find a sender"
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setHighlight(Math.min(shown.length - 1, active + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setHighlight(Math.max(0, active - 1));
          } else if (event.key === "Enter") {
            event.preventDefault();
            const option = shown[active];
            if (option !== undefined) onChoose(option);
          }
        }}
        className="h-10 select-text border-hairline border-b bg-transparent px-3.5 text-[14px] outline-none placeholder:text-muted-foreground"
      />
      <div role="listbox" aria-label="Senders" className="max-h-80 overflow-y-auto p-1.5">
        {shown.length === 0 ? (
          <p className="px-3 py-4 text-[13.5px] text-muted-foreground">No sender matches.</p>
        ) : null}
        {shown.map((option, index) => {
          const current = option.id === currentId;
          return (
            <div
              key={option.id}
              role="option"
              aria-selected={index === active}
              aria-current={current || undefined}
              data-from-option={option.identity.address}
              onPointerMove={() => {
                if (index !== active) setHighlight(index);
              }}
              onClick={() => onChoose(option)}
              className={cn(
                "flex h-10 items-center gap-3 rounded-lg pr-3 pl-2.5 text-[13.5px]",
                index === active && "bg-accent-tint",
              )}
            >
              <span className="flex w-4 shrink-0 justify-center">
                {current ? <CheckIcon aria-label="Current sender" className="size-4 text-accent" /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <IdentityText identity={option.identity} />
              </span>
              <span className="shrink-0 text-[12.5px] text-muted-foreground">{option.accountLabel}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Who the message is from, as part of the compose sentence. It opens a short list of every address
 * Mail sends from, the current one checked, found by typing and driven by the keyboard.
 */
export function FromPicker({ draft }: { readonly draft: ComposeDraft }) {
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const openFor = useAtomValue(fromPickerAtom);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = identityOptions(everyAccount);
  const currentId =
    draft.accountId === null || draft.fromAddress === null
      ? null
      : `${draft.accountId}:${draft.fromAddress}`;
  const current = options.find((option) => option.id === currentId);
  const open = openFor === draft.id;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => setFromPicker(next ? draft.id : null)}
    >
      <Popover.Trigger
        ref={trigger}
        className="flex h-8 min-w-0 max-w-full items-center gap-2 rounded-md px-1.5 text-left text-[14px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/50 data-[popup-open]:bg-hover"
        data-from-picker=""
      >
        {current === undefined ? (
          <span className="text-muted-foreground">Choose who it is from</span>
        ) : (
          <span className="flex min-w-0 items-baseline gap-2">
            <IdentityText identity={current.identity} />
            {options.length > 1 ? (
              <span className="shrink-0 text-[12.5px] text-muted-foreground">{current.accountLabel}</span>
            ) : null}
          </span>
        )}
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-[130]">
          <Popover.Popup
            className="app-no-drag w-[min(34rem,calc(100vw-3rem))] overflow-hidden rounded-xl border border-hairline bg-surface text-foreground shadow-[0_16px_40px_-16px_rgb(0_0_0/35%)] outline-none transition-[opacity,transform] duration-100 data-ending-style:-translate-y-1 data-ending-style:opacity-0 data-starting-style:-translate-y-1 data-starting-style:opacity-0"
            finalFocus={false}
          >
            <PickerList
              options={options}
              currentId={currentId}
              onChoose={(option) => {
                chooseSender(draft.id, option.accountId, option.identity.address);
                setFromPicker(null);
              }}
            />
            <div className="flex h-8 items-center gap-4 border-hairline border-t px-3.5 text-[12.5px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <Keys keys={["↑", "↓"]} /> choose
              </span>
              <span className="flex items-center gap-1.5">
                <Keys keys={["↩"]} /> use
              </span>
              <span className="ml-auto flex items-center gap-1.5">
                <Keys keys={[MOD, "⇧", "F"]} /> change sender
              </span>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
