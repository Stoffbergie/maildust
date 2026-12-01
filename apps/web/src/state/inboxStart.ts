import { MAIL_METHODS } from "@mailbridge/contracts";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { clearUndo, setUndo } from "./actions";
import { isInboxSource } from "./inboxOrder";
import { replaceLists } from "./lists";
import { failureOf, makeLoadable } from "./loadable";
import { scopeCounts } from "./mailData";
import { type ListSource, locationOf } from "./scopes";

/** How many days a fresh start keeps in the inbox. */
export const FRESH_START_DAYS = 7;
const DAY_MILLIS = 86_400_000;

/** Where the inbox starts, whether the day-one question was answered, and the full count. */
export const inboxStart = makeLoadable(
  MailClient.MailClient.use((client) => client[MAIL_METHODS.inboxStartGet]({})),
);

function showsSettled(source: ListSource): boolean {
  if (source._tag !== "scope") return false;
  const location = locationOf(source.scopeKey);
  return location._tag === "place" && location.place === "archive";
}

/** Seven days before now, as the server stores it. */
export function freshStartTime(): string {
  return DateTime.formatIso(DateTime.makeUnsafe(Date.now() - FRESH_START_DAYS * DAY_MILLIS));
}

/**
 * Saves where the inbox starts, or clears it with null, then reads the inbox and Settled again
 * from their first pages. Resolves to null when saved, else to why not.
 */
export async function setInboxStart(startsAt: string | null): Promise<string | null> {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.inboxStartSet]({ startsAt })),
  );
  void inboxStart.refresh();
  void scopeCounts.refresh();
  if (Exit.isFailure(exit)) {
    const failure = failureOf(exit);
    return failure instanceof Error ? failure.message : "Mailbridge's server did not answer.";
  }
  replaceLists((source) => isInboxSource(source) || showsSettled(source));
  return null;
}

/** From the command palette: changes where the inbox starts at once, with a toast and Undo. */
export async function changeInboxStart(startsAt: string | null, label: string) {
  const previous = appAtomRegistry.get(inboxStart.atom).value?.startsAt ?? null;
  const problem = await setInboxStart(startsAt);
  if (problem !== null) {
    showToast({ title: "Couldn't change the inbox", description: problem, tone: "error" });
    return;
  }
  const run = () => {
    clearUndo(run);
    void setInboxStart(previous);
  };
  setUndo({ label, run });
  showToast({ title: label, action: { label: "Undo", run }, id: "undo" });
}
