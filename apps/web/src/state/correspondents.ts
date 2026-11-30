import { useAtomValue } from "@effect/atom-react";
import {
  MAIL_METHODS,
  MAX_IDENTITY_HISTORY_ADDRESSES,
  type Address,
  type CorrespondentHistory,
} from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { isValidAddress } from "../lib/addresses";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";

const known = new Map<string, CorrespondentHistory>();
const asked = new Set<string>();

/** Bumped whenever a correspondent's history arrives, so drafts that read it draw again. */
const correspondentsVersionAtom = Atom.make(0).pipe(Atom.keepAlive);

function normalise(address: string): string {
  return address.trim().toLowerCase();
}

async function load(addresses: ReadonlyArray<string>) {
  const missing = [...new Set(addresses.map(normalise))].filter(
    (address) => isValidAddress(address) && !asked.has(address),
  );
  if (missing.length === 0) return;
  for (const address of missing) asked.add(address);
  for (let start = 0; start < missing.length; start += MAX_IDENTITY_HISTORY_ADDRESSES) {
    const batch = missing.slice(start, start + MAX_IDENTITY_HISTORY_ADDRESSES);
    const exit = await runMail(
      MailClient.MailClient.use((client) =>
        client[MAIL_METHODS.identityHistory]({ addresses: batch }),
      ),
    );
    if (Exit.isFailure(exit)) {
      for (const address of batch) asked.delete(address);
      continue;
    }
    for (const entry of exit.value.correspondents) known.set(normalise(entry.address), entry);
    appAtomRegistry.update(correspondentsVersionAtom, (version) => version + 1);
  }
}

/**
 * What the store knows about how the user and these people have written to each other. `version`
 * names the arrivals it reflects, so a memoised caller reads it again when more arrive.
 */
export function correspondentsFor(
  addresses: ReadonlyArray<Address>,
  version: number,
): ReadonlyArray<CorrespondentHistory> {
  if (version < 0) return [];
  return addresses.flatMap((address) => {
    const entry = known.get(normalise(address.address));
    return entry === undefined ? [] : [entry];
  });
}

/** Loads the history of a draft's recipients as they change, and draws again when it arrives. */
export function useCorrespondents(
  recipients: ReadonlyArray<Address>,
): ReadonlyArray<CorrespondentHistory> {
  const version = useAtomValue(correspondentsVersionAtom);
  const key = recipients.map((address) => normalise(address.address)).join(",");
  useEffect(() => {
    if (key !== "") void load(key.split(","));
  }, [key]);
  return correspondentsFor(recipients, version);
}
