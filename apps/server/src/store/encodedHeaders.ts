import { headerDisplayText } from "@mailbridge/shared/encodedWords";

import type { OpenMailStore } from "./MailStoreDatabase.ts";
import { numberColumn, textColumn } from "./messageRows.ts";

export interface EncodedName {
  readonly address: string;
  /** The name as Mail stored it, still holding encoded words. */
  readonly stored: string;
  /** The name as the list shows it, decoded. */
  readonly shown: string;
}

/**
 * The subjects and names Mail stored still holding encoded words, decoded once. There are only a
 * handful, so search matches them here instead of decoding the tables on every search.
 */
export interface EncodedHeaders {
  /** Each subject as the list shows it, lower-cased, by its row in `subjects`. */
  readonly subjects: ReadonlyMap<number, string>;
  /** Each name by its row in `addresses`. */
  readonly names: ReadonlyMap<number, EncodedName>;
}

interface KnownHeaders {
  lastSubjectRowId: number;
  lastAddressRowId: number;
  readonly subjects: Map<number, string>;
  readonly names: Map<number, EncodedName>;
}

const knownByStore = new WeakMap<OpenMailStore, KnownHeaders>();

function newestRowId(store: OpenMailStore, table: "subjects" | "addresses"): number {
  const row = store.statement(`SELECT max(ROWID) AS n FROM ${table}`).get();
  return row === undefined ? 0 : numberColumn(row, "n");
}

function addNewSubjects(store: OpenMailStore, known: KnownHeaders) {
  const newest = newestRowId(store, "subjects");
  if (newest <= known.lastSubjectRowId) return;
  const rows = store
    .statement("SELECT ROWID AS id, subject FROM subjects WHERE ROWID > ? AND subject LIKE '%=?%'")
    .all(known.lastSubjectRowId);
  for (const row of rows) {
    const shown = headerDisplayText(textColumn(row, "subject") ?? "");
    known.subjects.set(numberColumn(row, "id"), shown.toLocaleLowerCase());
  }
  known.lastSubjectRowId = newest;
}

function addNewNames(store: OpenMailStore, known: KnownHeaders) {
  const newest = newestRowId(store, "addresses");
  if (newest <= known.lastAddressRowId) return;
  const rows = store
    .statement(
      "SELECT ROWID AS id, address, comment FROM addresses WHERE ROWID > ? AND comment LIKE '%=?%'",
    )
    .all(known.lastAddressRowId);
  for (const row of rows) {
    const stored = textColumn(row, "comment") ?? "";
    known.names.set(numberColumn(row, "id"), {
      address: textColumn(row, "address") ?? "",
      stored,
      shown: headerDisplayText(stored),
    });
  }
  known.lastAddressRowId = newest;
}

/** The encoded subjects and names, read in full once and then only from rows added since. */
export function encodedHeaders(store: OpenMailStore): EncodedHeaders {
  const known = knownByStore.get(store) ?? {
    lastSubjectRowId: 0,
    lastAddressRowId: 0,
    subjects: new Map<number, string>(),
    names: new Map<number, EncodedName>(),
  };
  knownByStore.set(store, known);
  addNewSubjects(store, known);
  addNewNames(store, known);
  return known;
}
