import {
  MAIL_METHODS,
  type ActionGroup,
  type AccountId,
  type CreatedLocalConnection,
  type LocalActivityEntry,
  type LocalConnection,
  type LocalConnectionId,
  type LocalSendReach,
} from "@maildust/contracts";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { closeQuestion, questionAtom } from "./questions";
import { openPalette } from "./ui";

/** The connections MCP clients and the CLI use, as last read. */
export const localConnectionsAtom = Atom.make<ReadonlyArray<LocalConnection>>([]).pipe(
  Atom.keepAlive,
);

/** The connection the palette is showing, for its accounts, groups and reach. */
export const chosenConnectionAtom = Atom.make<LocalConnectionId | null>(null).pipe(Atom.keepAlive);

/** A connection just made, with its token, shown once and then forgotten. */
export const createdConnectionAtom = Atom.make<CreatedLocalConnection | null>(null).pipe(
  Atom.keepAlive,
);

/** Every connection's recent calls, newest first, as last read. */
export const localActivityAtom = Atom.make<ReadonlyArray<LocalActivityEntry>>([]).pipe(
  Atom.keepAlive,
);

const NOT_SAVED = "Maildust couldn't save it. Try again.";

function setConnection(changed: LocalConnection) {
  appAtomRegistry.update(localConnectionsAtom, (current) =>
    current.map((connection) => (connection.id === changed.id ? changed : connection)),
  );
}

export async function refreshLocalConnections() {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.localAccessList]({})),
  );
  if (Exit.isSuccess(exit)) appAtomRegistry.set(localConnectionsAtom, exit.value.connections);
}

export async function refreshLocalActivity() {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.localAccessActivity]({})),
  );
  if (Exit.isSuccess(exit)) appAtomRegistry.set(localActivityAtom, exit.value.entries);
}

/** Makes a connection that may read, in no account yet, and shows its token once. */
export async function createLocalConnection(name: string) {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.localAccessCreate]({ name })),
  );
  if (Exit.isFailure(exit)) {
    showToast({ title: `Couldn't connect ${name}`, description: NOT_SAVED, tone: "error" });
    return;
  }
  appAtomRegistry.update(localConnectionsAtom, (current) => [...current, exit.value.connection]);
  appAtomRegistry.set(chosenConnectionAtom, exit.value.connection.id);
  appAtomRegistry.set(createdConnectionAtom, exit.value);
}

export function openConnection(id: LocalConnectionId) {
  appAtomRegistry.set(chosenConnectionAtom, id);
  openPalette("connection");
}

async function updateConnection(
  connection: LocalConnection,
  patch: {
    readonly accountIds?: ReadonlyArray<AccountId>;
    readonly groups?: ReadonlyArray<ActionGroup>;
    readonly sendTo?: LocalSendReach;
  },
) {
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.localAccessUpdate]({ id: connection.id, ...patch }),
    ),
  );
  if (Exit.isFailure(exit)) {
    showToast({
      title: `Couldn't change ${connection.name}`,
      description: NOT_SAVED,
      tone: "error",
    });
    return;
  }
  setConnection(exit.value);
  openPalette("connection");
}

/** Lets the connection use an account, or stops it, from its next call. */
export function toggleConnectionAccount(connection: LocalConnection, accountId: AccountId) {
  const accountIds = connection.accountIds.includes(accountId)
    ? connection.accountIds.filter((id) => id !== accountId)
    : [...connection.accountIds, accountId];
  return updateConnection(connection, { accountIds });
}

/** Lets the connection do what a group allows, or stops it, from its next call. */
export function toggleConnectionGroup(connection: LocalConnection, group: ActionGroup) {
  const groups = connection.groups.includes(group)
    ? connection.groups.filter((each) => each !== group)
    : [...connection.groups, group];
  return updateConnection(connection, { groups });
}

export function toggleConnectionReach(connection: LocalConnection) {
  return updateConnection(connection, {
    sendTo: connection.sendTo === "anyone" ? "known" : "anyone",
  });
}

export function askToRevoke(connection: LocalConnection) {
  closeQuestion();
  appAtomRegistry.set(questionAtom, { _tag: "revokeConnection", connection });
}

/** Revokes the connection: its token stops working at once, and this cannot be undone. */
export async function revokeConnection(connection: LocalConnection) {
  closeQuestion();
  const exit = await runMail(
    MailClient.MailClient.use((client) =>
      client[MAIL_METHODS.localAccessRevoke]({ id: connection.id }),
    ),
  );
  if (Exit.isFailure(exit)) {
    showToast({
      title: `Couldn't revoke ${connection.name}`,
      description: NOT_SAVED,
      tone: "error",
    });
    return;
  }
  appAtomRegistry.set(localConnectionsAtom, exit.value.connections);
  showToast({ title: `${connection.name} is revoked`, description: "Its token no longer works." });
}
