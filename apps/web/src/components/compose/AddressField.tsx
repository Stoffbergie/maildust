import { Popover } from "@base-ui/react/popover";
import type { Address } from "@maildust/contracts";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type * as React from "react";

import { displayName, formatAddress, isValidAddress, parseAddressList } from "~/lib/addresses";
import { cn } from "~/lib/utils";
import { usePeopleSuggestions } from "~/state/peopleSuggestions";

import { SenderAvatar } from "../SenderAvatar";
import { Tooltip } from "../ui/tooltip";
import { claimComposerEscape } from "./composerEscape";
import { FieldRow } from "./FieldRow";

const COMMIT_KEYS = new Set(["Enter", ",", ";"]);

/**
 * A recipient: their icon and name. Hovering the icon turns it into a remove button in the same
 * place, so nothing moves; clicking the name puts the address back into the field to edit.
 */
function RecipientChip({
  address,
  onRemove,
  onEdit,
}: {
  readonly address: Address;
  readonly onRemove: () => void;
  readonly onEdit: () => void;
}) {
  const valid = isValidAddress(address.address);
  return (
    <Tooltip
      label={valid ? formatAddress(address) : `${address.address} is not a valid address`}
      side="top"
    >
      <span
        className="group/chip inline-flex h-chip max-w-full items-center gap-2 rounded-full bg-chip pr-2.5 pl-1"
        data-address-token={valid ? "valid" : "invalid"}
      >
        <span className="relative flex size-5 shrink-0">
          <SenderAvatar address={address} size={20} className="group-hover/chip:invisible" />
          <button
            type="button"
            aria-label={`Remove ${displayName(address)}`}
            tabIndex={-1}
            onClick={onRemove}
            className="invisible absolute inset-0 flex items-center justify-center rounded-full bg-send text-fg transition-[scale] duration-120 ease-(--ease-out-quick) before:absolute before:-inset-1.5 before:content-[''] group-hover/chip:visible active:[scale:var(--motion-press-icon-scale)]"
          >
            <XIcon size={12} strokeWidth={2.6} />
          </button>
        </span>
        <button
          type="button"
          tabIndex={-1}
          onClick={onEdit}
          className={cn("truncate text-left", valid ? "text-fg" : "text-danger")}
        >
          {displayName(address)}
        </button>
      </span>
    </Tooltip>
  );
}

/** A recipient row: typed, pasted and suggested addresses become chips. */
export function AddressField({
  label,
  addresses,
  onChange,
  autoFocus = false,
  trailing,
  inputRef,
  extra,
}: {
  readonly label: string;
  readonly addresses: ReadonlyArray<Address>;
  readonly onChange: (addresses: ReadonlyArray<Address>) => void;
  readonly autoFocus?: boolean;
  readonly trailing?: React.ReactNode;
  readonly inputRef?: React.Ref<HTMLInputElement>;
  /** Quiet offers after the typed text, such as people usually on these messages. */
  readonly extra?: React.ReactNode;
}) {
  const [text, setText] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const suggestions = usePeopleSuggestions(text, addresses, focused);
  const suggestionsOpen = suggestions.length > 0 && !dismissed;
  const anchor = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const keyboardNav = useRef(false);
  const highlighted = suggestions[Math.min(highlight, suggestions.length - 1)];
  const activeAddress = highlighted?.address ?? null;

  useEffect(() => {
    if (!suggestionsOpen || activeAddress === null || !keyboardNav.current) return;
    keyboardNav.current = false;
    listboxRef.current
      ?.querySelector<HTMLElement>(`[data-address-suggestion="${CSS.escape(activeAddress)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [suggestionsOpen, activeAddress]);

  function add(next: ReadonlyArray<Address>) {
    if (next.length === 0) return;
    const known = new Set(addresses.map((address) => address.address.toLowerCase()));
    const fresh = next.filter((address) => !known.has(address.address.toLowerCase()));
    onChange([...addresses, ...fresh]);
    setText("");
    setHighlight(0);
    setDismissed(false);
  }

  function commitText() {
    add(parseAddressList(text));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape" && suggestionsOpen) {
      event.preventDefault();
      event.stopPropagation();
      claimComposerEscape(event.nativeEvent);
      setDismissed(true);
      return;
    }
    if (event.key === "ArrowDown" && suggestionsOpen) {
      event.preventDefault();
      keyboardNav.current = true;
      setHighlight((current) => Math.min(suggestions.length - 1, current + 1));
      return;
    }
    if (event.key === "ArrowUp" && suggestionsOpen) {
      event.preventDefault();
      keyboardNav.current = true;
      setHighlight((current) => Math.max(0, current - 1));
      return;
    }
    if (event.key === "Backspace" && text === "" && addresses.length > 0) {
      event.preventDefault();
      onChange(addresses.slice(0, -1));
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      if (event.key === "Enter") commitText();
      return;
    }
    const commits = COMMIT_KEYS.has(event.key) || (event.key === "Tab" && text.trim() !== "");
    if (!commits) return;
    if (text.trim() === "") {
      if (event.key !== "Tab") event.preventDefault();
      return;
    }
    event.preventDefault();
    if (suggestionsOpen && highlighted !== undefined && event.key !== "," && event.key !== ";") {
      add([highlighted]);
    } else {
      commitText();
    }
  }

  return (
    <FieldRow label={label} wraps data-address-field={label}>
      <div
        ref={anchor}
        className="flex max-h-32 min-w-0 flex-1 flex-wrap items-center gap-1.5 overflow-y-auto overscroll-contain"
      >
        {addresses.map((address, index) => (
          <RecipientChip
            key={address.address}
            address={address}
            onRemove={() => onChange(addresses.filter((_, position) => position !== index))}
            onEdit={() => {
              onChange(addresses.filter((_, position) => position !== index));
              setText(formatAddress(address));
              setDismissed(false);
              anchor.current?.querySelector("input")?.focus();
            }}
          />
        ))}
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setText(event.target.value);
            setHighlight(0);
            setDismissed(false);
          }}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (!/[,;\n]/.test(pasted)) return;
            event.preventDefault();
            add(parseAddressList(`${text}${pasted}`));
          }}
          onFocus={() => {
            setFocused(true);
            setDismissed(false);
          }}
          onBlur={() => {
            setFocused(false);
            commitText();
          }}
          className="h-chip min-w-24 flex-1 select-text bg-transparent text-fg outline-none"
        />
        {extra}
      </div>
      {trailing}
      <Popover.Root
        open={suggestionsOpen}
        modal={false}
        onOpenChange={(next) => {
          if (!next) setDismissed(true);
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchor}
            side="bottom"
            align="start"
            sideOffset={13}
            className="z-[130]"
          >
            <Popover.Popup
              ref={listboxRef}
              initialFocus={false}
              finalFocus={false}
              role="listbox"
              className="app-no-drag flex max-h-[min(20rem,var(--available-height,20rem))] w-[min(20rem,calc(100vw-32px))] origin-(--transform-origin) flex-col gap-0.5 overflow-y-auto overscroll-contain rounded-popover border border-popover-border bg-popover p-1 shadow-popover outline-none transition-[opacity,scale] duration-100 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none"
              data-address-suggestions={label}
            >
              {suggestions.map((suggestion, index) => (
                <button
                  key={suggestion.address}
                  type="button"
                  role="option"
                  aria-selected={suggestion === highlighted}
                  data-address-suggestion={suggestion.address}
                  onPointerMove={() => {
                    keyboardNav.current = false;
                    if (index !== highlight) setHighlight(index);
                  }}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    add([suggestion]);
                  }}
                  className={cn(
                    "flex h-option w-full shrink-0 items-center gap-2 rounded-clip pr-2.5 pl-3 text-left",
                    suggestion === highlighted && "bg-popover-chosen",
                  )}
                >
                  <span className="min-w-0 max-w-[55%] truncate font-medium text-fg">
                    {displayName(suggestion)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-icon">{suggestion.address}</span>
                </button>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </FieldRow>
  );
}
