import type { Address } from "@maildust/contracts";
import { PlusIcon } from "lucide-react";

import { displayName, formatAddress } from "~/lib/addresses";

import { Tooltip } from "../ui/tooltip";

/** People usually on messages with these recipients, offered quietly; a click adds one. */
export function UsualCompanions({
  people,
  onAdd,
}: {
  readonly people: ReadonlyArray<Address>;
  readonly onAdd: (person: Address) => void;
}) {
  if (people.length === 0) return null;
  return (
    <span className="flex min-w-0 max-w-full flex-wrap items-center gap-1" data-usual-companions="">
      {people.map((person) => (
        <Tooltip
          key={person.address}
          label={`Usually on these messages: ${formatAddress(person)}`}
          side="top"
        >
          <button
            type="button"
            tabIndex={-1}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onAdd(person)}
            className="flex h-chip min-w-0 max-w-full items-center gap-1 rounded-full pr-2.5 pl-1.5 text-secondary transition-[scale,background-color,color] duration-120 ease-(--ease-out-quick) hover:bg-chip hover:text-fg active:[scale:var(--motion-press-scale)]"
            data-usual-companion={person.address}
          >
            <PlusIcon size={13} strokeWidth={2.2} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{displayName(person)}</span>
          </button>
        </Tooltip>
      ))}
    </span>
  );
}
