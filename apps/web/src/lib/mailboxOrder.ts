import type { AccountId, Mailbox, MailboxRole } from "@mailbridge/contracts";

const ROLE_ORDER: Record<MailboxRole, number> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  trash: 5,
  other: 6,
};

const ROLE_NAMES: Partial<Record<MailboxRole, string>> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sent: "Sent",
  junk: "Junk",
  trash: "Trash",
};

export function mailboxName(mailbox: Mailbox): string {
  return ROLE_NAMES[mailbox.role] ?? mailbox.displayName;
}

function pathKey(mailbox: Mailbox): string {
  return mailbox.path.join("/").toLocaleLowerCase();
}

/** Mail's order: special mailboxes by role, then folders alphabetically by path. */
export function orderedMailboxes(
  mailboxes: ReadonlyArray<Mailbox>,
  accountId: AccountId,
): ReadonlyArray<Mailbox> {
  return mailboxes
    .filter((mailbox) => mailbox.accountId === accountId)
    .toSorted((left, right) => {
      const byRole = ROLE_ORDER[left.role] - ROLE_ORDER[right.role];
      if (byRole !== 0) return byRole;
      return pathKey(left).localeCompare(pathKey(right));
    });
}

export interface MailboxRow {
  readonly kind: "mailbox";
  readonly mailbox: Mailbox;
  readonly depth: number;
}

export interface FolderRow {
  readonly kind: "folder";
  readonly name: string;
  readonly depth: number;
  readonly key: string;
}

/**
 * Rows for an account's sidebar section. Folders nest by path; a parent that is not a mailbox of
 * its own still gets a heading row so its children read as a group.
 */
export function mailboxRows(
  mailboxes: ReadonlyArray<Mailbox>,
  accountId: AccountId,
): ReadonlyArray<MailboxRow | FolderRow> {
  const rows: Array<MailboxRow | FolderRow> = [];
  const shownParents = new Set<string>();
  const ordered = orderedMailboxes(mailboxes, accountId);
  const knownPaths = new Set(ordered.map(pathKey));
  for (const mailbox of ordered) {
    if (mailbox.role !== "other") {
      rows.push({ kind: "mailbox", mailbox, depth: 0 });
      continue;
    }
    for (let depth = 1; depth < mailbox.path.length; depth += 1) {
      const parentPath = mailbox.path.slice(0, depth);
      const parentKey = parentPath.join("/").toLocaleLowerCase();
      if (knownPaths.has(parentKey) || shownParents.has(parentKey)) continue;
      shownParents.add(parentKey);
      rows.push({
        kind: "folder",
        name: parentPath.at(-1) ?? "",
        depth: depth - 1,
        key: parentKey,
      });
    }
    rows.push({ kind: "mailbox", mailbox, depth: mailbox.path.length - 1 });
  }
  return rows;
}
