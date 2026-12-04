import { useAtomValue } from "@effect/atom-react";
import type {
  ActionGroup,
  LocalActivityEntry,
  LocalActivityOutcome,
  LocalConnection,
} from "@maildust/contracts";

import { accounts } from "~/state/mailData";
import {
  askToRevoke,
  chosenConnectionAtom,
  createLocalConnection,
  localActivityAtom,
  localConnectionsAtom,
  openConnection,
  toggleConnectionAccount,
  toggleConnectionGroup,
  toggleConnectionReach,
} from "~/state/localConnections";
import { accountNamesAtom } from "~/state/places";

/** What each group lets a connection do, in the order the palette offers them. Read is always on. */
const GROUP_TITLES: ReadonlyArray<{ readonly group: ActionGroup; readonly title: string }> = [
  { group: "organise", title: "Organise mail" },
  { group: "draft", title: "Draft for you to send" },
  { group: "send", title: "Send mail" },
  { group: "appearance", title: "Change how Maildust looks" },
];

const OUTCOME_WORDS: Record<LocalActivityOutcome, string> = {
  done: "done",
  notRunning: "Maildust was closed",
  unauthorized: "wrong token",
  notPermitted: "not allowed",
  notFound: "not found",
  invalid: "invalid request",
  unavailable: "unavailable",
  failed: "failed",
};

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function onOff(on: boolean): string {
  return on ? "On" : "Off";
}

function whatItMay(connection: LocalConnection): string {
  const accountCount = connection.accountIds.length;
  const accountWords = accountCount === 1 ? "1 account" : `${accountCount} accounts`;
  return `${accountWords} · ${connection.groups.join(", ")}`;
}

function whenCalled(at: string): string {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return TIME.format(date);
  return `${DAY.format(date)}, ${TIME.format(date)}`;
}

function activityDetail(entry: LocalActivityEntry): string {
  const parts = [entry.connection, OUTCOME_WORDS[entry.outcome]];
  if (entry.targets > 0) parts.push(entry.targets === 1 ? "1 item" : `${entry.targets} items`);
  parts.push(whenCalled(entry.at));
  return parts.join(" · ");
}

/** The typed text names the new connection. */
export function useConnectItems(query: string) {
  const name = query.trim();
  if (name === "") return [];
  return [
    {
      id: "connect:new",
      title: `Connect “${name}”`,
      section: "New connection",
      run: () => void createLocalConnection(name),
    },
  ];
}

/** Every connection, with how many accounts it may use and what it may do. */
export function useConnectionsItems() {
  const connections = useAtomValue(localConnectionsAtom);
  return connections.map((connection) => ({
    id: `connection:${connection.id}`,
    title: connection.name,
    detail: whatItMay(connection),
    section: "Choose one to change",
    run: () => openConnection(connection.id),
  }));
}

/** The chosen connection's accounts, groups and reach, each chosen to turn it on or off. */
export function useConnectionItems() {
  const connections = useAtomValue(localConnectionsAtom);
  const chosenId = useAtomValue(chosenConnectionAtom);
  const everyAccount = useAtomValue(accounts.atom).value ?? [];
  const names = useAtomValue(accountNamesAtom);
  const connection = connections.find((each) => each.id === chosenId);
  if (connection === undefined) return [];
  const accountItems = everyAccount.map((account) => ({
    id: `connection-account:${account.id}`,
    title: names.get(account.id) ?? account.name,
    detail: onOff(connection.accountIds.includes(account.id)),
    section: `${connection.name} may use`,
    run: () => void toggleConnectionAccount(connection, account.id),
  }));
  const groupItems = GROUP_TITLES.map(({ group, title }) => ({
    id: `connection-group:${group}`,
    title,
    detail: onOff(connection.groups.includes(group)),
    section: `${connection.name} may`,
    run: () => void toggleConnectionGroup(connection, group),
  }));
  const reachItem = {
    id: "connection-reach",
    title: "Send to anyone, not only people you know",
    detail: onOff(connection.sendTo === "anyone"),
    section: `${connection.name} may`,
    run: () => void toggleConnectionReach(connection),
  };
  const revokeItem = {
    id: "connection-revoke",
    title: `Revoke ${connection.name}`,
    section: "Connection",
    run: () => askToRevoke(connection),
  };
  return [...accountItems, ...groupItems, reachItem, revokeItem];
}

/** Every connection's recent calls, newest first. Choosing one does nothing more. */
export function useActivityItems() {
  const entries = useAtomValue(localActivityAtom);
  return entries.map((entry, index) => ({
    id: `activity:${index}:${entry.at}`,
    title: entry.dryRun ? `${entry.operation}, dry run` : entry.operation,
    detail: activityDetail(entry),
    section: "Recent calls by agents",
    run: () => undefined,
  }));
}
