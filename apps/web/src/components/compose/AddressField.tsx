import type { Address } from "@mailbridge/contracts";
import { XIcon } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { displayName, formatAddress, isValidAddress, parseAddressList } from "~/lib/addresses";
import { cn } from "~/lib/utils";
import { suggestAddresses } from "~/state/contacts";

const COMMIT_KEYS = new Set(["Enter", ",", ";"]);

function AddressToken({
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
    <span
      className={cn(
        "inline-flex h-6 max-w-full items-center gap-0.5 rounded-full pr-0.5 pl-2.5 text-[13.5px]",
        valid
          ? "bg-key text-foreground"
          : "bg-destructive/10 text-destructive ring-1 ring-destructive/40",
      )}
      data-address-token={valid ? "valid" : "invalid"}
      title={valid ? formatAddress(address) : `${address.address} is not a valid address`}
    >
      <button type="button" className="truncate" onClick={onEdit} tabIndex={-1}>
        {displayName(address)}
      </button>
      <button
        type="button"
        aria-label={`Remove ${displayName(address)}`}
        tabIndex={-1}
        onClick={onRemove}
        className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
      >
        <XIcon className="size-2.5" strokeWidth={2.5} />
      </button>
    </span>
  );
}

/** An address line that turns typed, pasted and suggested addresses into tokens. */
export function AddressField({
  label,
  addresses,
  onChange,
  autoFocus = false,
  trailing,
}: {
  readonly label: string;
  readonly addresses: ReadonlyArray<Address>;
  readonly onChange: (addresses: ReadonlyArray<Address>) => void;
  readonly autoFocus?: boolean;
  readonly trailing?: React.ReactNode;
}) {
  const [text, setText] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [focused, setFocused] = useState(false);
  const suggestions = focused ? suggestAddresses(text, addresses) : [];
  const highlighted = suggestions[Math.min(highlight, suggestions.length - 1)];

  function add(next: ReadonlyArray<Address>) {
    if (next.length === 0) return;
    const known = new Set(addresses.map((address) => address.address.toLowerCase()));
    const fresh = next.filter((address) => !known.has(address.address.toLowerCase()));
    onChange([...addresses, ...fresh]);
    setText("");
    setHighlight(0);
  }

  function commitText() {
    add(parseAddressList(text));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && suggestions.length > 0) {
      event.preventDefault();
      setHighlight((current) => Math.min(suggestions.length - 1, current + 1));
      return;
    }
    if (event.key === "ArrowUp" && suggestions.length > 0) {
      event.preventDefault();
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
    if (highlighted !== undefined && event.key !== "," && event.key !== ";") add([highlighted]);
    else commitText();
  }

  return (
    <div className="relative flex min-h-9 items-start gap-3 py-1.5" data-address-field={label}>
      <span className="mt-[3px] w-14 shrink-0 text-[14px] text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {addresses.map((address, index) => (
          <AddressToken
            key={address.address}
            address={address}
            onRemove={() => onChange(addresses.filter((_, position) => position !== index))}
            onEdit={() => {
              onChange(addresses.filter((_, position) => position !== index));
              setText(formatAddress(address));
            }}
          />
        ))}
        <input
          autoFocus={autoFocus}
          value={text}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setText(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (!/[,;\n]/.test(pasted)) return;
            event.preventDefault();
            add(parseAddressList(`${text}${pasted}`));
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commitText();
          }}
          className="h-6 min-w-24 flex-1 select-text bg-transparent text-[14px] outline-none"
        />
      </div>
      {trailing}
      {suggestions.length > 0 ? (
        <div
          role="listbox"
          className="absolute top-full left-16 z-20 mt-1 w-80 overflow-hidden rounded-xl border border-hairline bg-surface p-1.5 shadow-[0_16px_40px_-16px_rgb(0_0_0/35%)]"
        >
          {suggestions.map((suggestion) => (
            <button
              key={suggestion.address}
              type="button"
              role="option"
              aria-selected={suggestion === highlighted}
              onPointerDown={(event) => {
                event.preventDefault();
                add([suggestion]);
              }}
              className={cn(
                "flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left",
                suggestion === highlighted && "bg-accent-tint",
              )}
            >
              <span className="truncate text-[13.5px]">{displayName(suggestion)}</span>
              <span className="truncate text-[12.5px] text-muted-foreground">
                {suggestion.address}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
