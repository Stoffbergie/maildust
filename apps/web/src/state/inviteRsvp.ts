import {
  DraftInvalidError,
  MAIL_METHODS,
  MailControllerUnavailableError,
  SendId,
  SendNotFoundError,
  type CalendarInvite,
  type Draft,
  type MessageDetail,
  type SendStatus,
} from "@maildust/contracts";
import {
  type InviteRsvpAnswer,
  buildInviteReplyIcs,
  rsvpBody,
  rsvpSubject,
} from "@maildust/shared/inviteReply";
import { replySender } from "@maildust/shared/replyDraft";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { readUiState, writeUiState } from "../lib/uiState";
import { randomId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { controllerProblemAtom } from "./actions";
import { MAY_HAVE_SENT_MESSAGE, SEND_FAILURE_MESSAGES } from "./compose";
import { failureOf } from "./loadable";
import { accounts } from "./mailData";

const RSVP_STORAGE_KEY = "invite.rsvp";
const MAX_REMEMBERED_RSVPS = 200;
const FOLLOW_ATTEMPTS = 5;
const FOLLOW_RETRY_MILLIS = 1_000;

const isDraftInvalid = Schema.is(DraftInvalidError);
const isControllerUnavailable = Schema.is(MailControllerUnavailableError);
const isSendNotFound = Schema.is(SendNotFoundError);

interface StoredRsvpEntry {
  readonly uid: string;
  readonly answer: InviteRsvpAnswer;
}

export interface RsvpTarget {
  readonly uid: string;
  readonly organizer: {
    readonly name: string | null;
    readonly address: string;
  };
}

function isAnswer(value: unknown): value is InviteRsvpAnswer {
  return value === "accepted" || value === "tentative" || value === "declined";
}

function readStoredRsvps(): ReadonlyArray<StoredRsvpEntry> {
  const stored = readUiState(RSVP_STORAGE_KEY);
  if (!Array.isArray(stored)) return [];
  const entries: Array<StoredRsvpEntry> = [];
  for (const raw of stored) {
    if (typeof raw !== "object" || raw === null) continue;
    const candidate = raw as { uid?: unknown; answer?: unknown };
    if (typeof candidate.uid === "string" && isAnswer(candidate.answer)) {
      entries.push({ uid: candidate.uid, answer: candidate.answer });
    }
  }
  return entries.slice(-MAX_REMEMBERED_RSVPS);
}

const storedRsvpsAtom = Atom.make<ReadonlyArray<StoredRsvpEntry>>(readStoredRsvps()).pipe(
  Atom.keepAlive,
);

/** Map of invite UID to the owner's latest RSVP answer sent from Maildust. */
export const inviteRsvpMapAtom = Atom.make((get): ReadonlyMap<string, InviteRsvpAnswer> => {
  return new Map(get(storedRsvpsAtom).map((entry) => [entry.uid, entry.answer] as const));
});

/** Invite UIDs currently submitting an RSVP reply. */
export const pendingRsvpAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
);

function rememberRsvp(uid: string, answer: InviteRsvpAnswer) {
  appAtomRegistry.update(storedRsvpsAtom, (current) => {
    const without = current.filter((entry) => entry.uid !== uid);
    const next = [...without, { uid, answer }].slice(-MAX_REMEMBERED_RSVPS);
    writeUiState(RSVP_STORAGE_KEY, next);
    return next;
  });
}

function setPending(uid: string, active: boolean) {
  appAtomRegistry.update(pendingRsvpAtom, (current) => {
    const next = new Set(current);
    if (active) next.add(uid);
    else next.delete(uid);
    return next;
  });
}

/** The owner's current RSVP answer for this invite, preferring the locally sent response. */
export function currentRsvpFor(
  invite: CalendarInvite,
  remembered: ReadonlyMap<string, InviteRsvpAnswer>,
): InviteRsvpAnswer | null {
  if (invite.uid !== null) {
    const local = remembered.get(invite.uid);
    if (local !== undefined) return local;
  }
  const owner = invite.attendees.find((attendee) => attendee.isOwner);
  if (owner === undefined) return null;
  if (
    owner.response === "accepted" ||
    owner.response === "tentative" ||
    owner.response === "declined"
  ) {
    return owner.response;
  }
  return null;
}

/** Narrowed UID and organiser when Maildust can safely send an inline RSVP for this invite. */
export function rsvpTargetOf(invite: CalendarInvite): RsvpTarget | null {
  if (invite.method !== "request" || invite.status === "cancelled") return null;
  if (invite.recurrenceId !== undefined && invite.recurrenceId !== "") return null;
  const uid = invite.uid?.trim() ?? "";
  const organizerAddress = invite.organizer?.address?.trim() ?? "";
  if (uid === "" || organizerAddress === "") return null;
  return {
    uid,
    organizer: {
      name: invite.organizer?.name ?? null,
      address: organizerAddress,
    },
  };
}

function responderFor(detail: MessageDetail, invite: CalendarInvite) {
  const everyAccount = appAtomRegistry.get(accounts.atom).value ?? [];
  const ownerAttendee = invite.attendees.find(
    (attendee) => attendee.isOwner && attendee.address !== null,
  );
  if (ownerAttendee?.address !== null && ownerAttendee?.address !== undefined) {
    const wanted = ownerAttendee.address.toLowerCase();
    for (const account of everyAccount) {
      const identity = account.identities.find((entry) => entry.address.toLowerCase() === wanted);
      if (identity !== undefined) {
        return { accountId: account.id, name: identity.name, address: identity.address };
      }
    }
  }
  const fallback = replySender(detail, everyAccount);
  if (fallback === null) return null;
  const account = everyAccount.find((candidate) => candidate.id === fallback.accountId);
  const identity = account?.identities.find(
    (entry) => entry.address.toLowerCase() === fallback.fromAddress.toLowerCase(),
  );
  return {
    accountId: fallback.accountId,
    name: identity?.name ?? null,
    address: fallback.fromAddress,
  };
}

const TOAST_LABEL: Readonly<Record<InviteRsvpAnswer, string>> = {
  accepted: "Accepted",
  tentative: "Tentative",
  declined: "Declined",
};

type RsvpOutcome =
  | { readonly _tag: "pending" }
  | { readonly _tag: "sent" }
  | { readonly _tag: "failed"; readonly message: string }
  | { readonly _tag: "uncertain"; readonly message: string };

function outcomeOf(status: SendStatus): RsvpOutcome {
  switch (status.state._tag) {
    case "queued":
    case "building":
    case "handingToMail":
    case "sending":
      return { _tag: "pending" };
    case "accepted":
    case "delivered":
    case "unconfirmed":
      return { _tag: "sent" };
    case "failed":
      return { _tag: "failed", message: SEND_FAILURE_MESSAGES[status.state.reason] };
    case "uncertain":
      return {
        _tag: "uncertain",
        message: `${SEND_FAILURE_MESSAGES[status.state.reason]} ${MAY_HAVE_SENT_MESSAGE}`,
      };
  }
}

function waitMillis(millis: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, millis));
}

async function followRsvpSend(sendId: SendId): Promise<Exclude<RsvpOutcome, { _tag: "pending" }>> {
  let latest: RsvpOutcome = { _tag: "pending" };
  for (let attempt = 0; attempt < FOLLOW_ATTEMPTS; attempt += 1) {
    const exit = await runMail(
      Stream.runForEach(
        Stream.unwrap(
          MailClient.MailClient.useSync((client) =>
            client[MAIL_METHODS.sendSubscribeStatus]({ sendId }),
          ),
        ).pipe(Stream.takeUntil((status) => outcomeOf(status)._tag !== "pending")),
        (status) =>
          Effect.sync(() => {
            latest = outcomeOf(status);
          }),
      ),
    );
    if (latest._tag !== "pending") return latest;
    if (Exit.isSuccess(exit)) break;
    if (isSendNotFound(failureOf(exit))) {
      return {
        _tag: "uncertain",
        message: `${SEND_FAILURE_MESSAGES.lostTrack} ${MAY_HAVE_SENT_MESSAGE}`,
      };
    }
    await waitMillis(FOLLOW_RETRY_MILLIS);
  }
  return {
    _tag: "uncertain",
    message: `${SEND_FAILURE_MESSAGES.lostTrack} ${MAY_HAVE_SENT_MESSAGE}`,
  };
}

function finishRsvpOutcome(
  uid: string,
  answer: InviteRsvpAnswer,
  title: string,
  outcome: Exclude<RsvpOutcome, { _tag: "pending" }>,
): boolean {
  if (outcome._tag === "sent") {
    rememberRsvp(uid, answer);
    showToast({ title: TOAST_LABEL[answer], description: title });
    return true;
  }
  if (outcome._tag === "failed") {
    showToast({
      title: "Couldn't send RSVP",
      description: outcome.message,
      tone: "error",
    });
    return false;
  }
  showToast({
    title: "RSVP may have been sent",
    description: outcome.message,
    tone: "error",
    timeout: 0,
  });
  return false;
}

/** Sends a `METHOD:REPLY` calendar RSVP to the organiser through Maildust's send pipeline. */
export async function sendInviteRsvp(
  detail: MessageDetail,
  invite: CalendarInvite,
  answer: InviteRsvpAnswer,
): Promise<boolean> {
  const target = rsvpTargetOf(invite);
  if (target === null) return false;
  if (appAtomRegistry.get(pendingRsvpAtom).has(target.uid)) return false;
  const responder = responderFor(detail, invite);
  if (responder === null) {
    showToast({
      title: "Couldn't send RSVP",
      description: "No sending account was found for this invite.",
      tone: "error",
    });
    return false;
  }
  const ics = buildInviteReplyIcs({
    invite,
    responder: { name: responder.name, address: responder.address },
    answer,
    nowMillis: Date.now(),
  });
  if (ics === null) return false;
  const title = invite.title.trim() === "" ? "Invitation" : invite.title.trim();
  const sendId = SendId.make(randomId());
  const draft: Draft = {
    accountId: responder.accountId,
    fromAddress: responder.address,
    to: [{ name: target.organizer.name, address: target.organizer.address }],
    cc: [],
    bcc: [],
    subject: rsvpSubject(answer, title),
    html: null,
    text: rsvpBody(answer, title),
    attachments: [],
    replyContext: null,
    calendarReply: ics,
  };
  setPending(target.uid, true);
  try {
    const exit = await runMail(
      MailClient.MailClient.use((client) => client[MAIL_METHODS.sendSubmit]({ sendId, draft })),
    );
    if (Exit.isFailure(exit)) {
      const error = failureOf(exit);
      if (isDraftInvalid(error) || isControllerUnavailable(error)) {
        if (isControllerUnavailable(error))
          appAtomRegistry.set(controllerProblemAtom, error.reason);
        showToast({
          title: "Couldn't send RSVP",
          description: error.message,
          tone: "error",
        });
        return false;
      }
      const followed = await followRsvpSend(sendId);
      return finishRsvpOutcome(target.uid, answer, title, followed);
    }
    const immediate = outcomeOf(exit.value);
    if (immediate._tag !== "pending") {
      return finishRsvpOutcome(target.uid, answer, title, immediate);
    }
    const followed = await followRsvpSend(sendId);
    return finishRsvpOutcome(target.uid, answer, title, followed);
  } finally {
    setPending(target.uid, false);
  }
}
