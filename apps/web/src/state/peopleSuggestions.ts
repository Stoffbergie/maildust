import { MAIL_METHODS, type Address } from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { useEffect, useState } from "react";

import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { suggestAddresses } from "./contacts";

const MAX_SUGGESTIONS = 6;

function lower(address: Address): string {
  return address.address.trim().toLowerCase();
}

/**
 * Recipient suggestions for what is typed, on every keystroke: the people the user writes to most
 * and most recently first, then other addresses seen in loaded mail.
 */
export function usePeopleSuggestions(
  text: string,
  exclude: ReadonlyArray<Address>,
  active: boolean,
): ReadonlyArray<Address> {
  const query = active ? text.trim() : "";
  const [ranked, setRanked] = useState<{
    readonly query: string;
    readonly people: ReadonlyArray<Address>;
  }>({ query: "", people: [] });
  useEffect(() => {
    if (query === "") return;
    let current = true;
    void runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.peopleSearch]({ query, limit: MAX_SUGGESTIONS + exclude.length }),
      ),
    ).then((exit) => {
      if (!current || Exit.isFailure(exit)) return;
      setRanked({
        query,
        people: exit.value.people.map((person) => ({ name: person.name, address: person.address })),
      });
    });
    return () => {
      current = false;
    };
  }, [query, exclude.length]);
  if (query === "") return [];
  const excluded = new Set(exclude.map(lower));
  const fromServer = ranked.query === query ? ranked.people : [];
  const merged: Array<Address> = [];
  for (const address of [...fromServer, ...suggestAddresses(query, exclude)]) {
    const id = lower(address);
    if (excluded.has(id) || merged.some((existing) => lower(existing) === id)) continue;
    merged.push(address);
    if (merged.length === MAX_SUGGESTIONS) break;
  }
  return merged;
}
