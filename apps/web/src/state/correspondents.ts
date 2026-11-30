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
const arriving = new Map<string, Promise<void>>();

/** Bumped whenever a correspondent's history arrives, so drafts that read it draw again. */
const correspondentsVersionAtom = Atom.make(0).pipe(Atom.keepAlive);

function normalise(address: string): string {
  return address.trim().toLowerCase();
}

async function loadBatch(batch: ReadonlyArray<string>) {
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.identityHistory]({ addresses: batch }),
    ),
  );
  for (const address of batch) arriving.delete(address);
  if (Exit.isFailure(exit)) {
    for (const address of batch) asked.delete(address);
    return;
  }
  for (const entry of exit.value.correspondents) known.set(normalise(entry.address), entry);
  appAtomRegistry.update(correspondentsVersionAtom, (version) => version + 1);
}

/** Asks for the history of the addresses not asked about yet, and waits for all of them. */
async function load(addresses: ReadonlyArray<string>) {
  const wanted = [...new Set(addresses.map(normalise))].filter(isValidAddress);
  const missing = wanted.filter((address) => !asked.has(address));
  for (const address of missing) asked.add(address);
  for (let start = 0; start < missing.length; start += MAX_IDENTITY_HISTORY_ADDRESSES) {
    const batch = missing.slice(start, start + MAX_IDENTITY_HISTORY_ADDRESSES);
    const loading = loadBatch(batch);
    for (const address of batch) arriving.set(address, loading);
  }
  await Promise.all(wanted.map((address) => arriving.get(address)));
}

/**
 * The history of these people once the store has answered for every one of them, for a check
 * that must not run on half an answer.
 */
export async function loadCorrespondents(
  addresses: ReadonlyArray<Address>,
): Promise<ReadonlyArray<CorrespondentHistory>> {
  await load(addresses.map((address) => address.address));
  return correspondentsFor(addresses, appAtomRegistry.get(correspondentsVersionAtom));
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
