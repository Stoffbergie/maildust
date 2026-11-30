// @effect-diagnostics nodeBuiltinImport:off -- The Contacts database is SQLite, read with node:sqlite like Mail's index.
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";

const DATABASE_NAME = "AddressBook-v22.abcddb";
const INLINE_DATA = 0x01;
const EXTERNAL_DATA = 0x02;

const PHOTO_ADDRESSES_SQL = `SELECT lower(trim(e.ZADDRESS)) AS address, r.Z_PK AS record
  FROM ZABCDEMAILADDRESS e JOIN ZABCDRECORD r ON r.Z_PK = e.ZOWNER
  WHERE e.ZADDRESS IS NOT NULL AND (r.ZTHUMBNAILIMAGEDATA IS NOT NULL OR r.ZIMAGEDATA IS NOT NULL)`;
const PHOTO_SQL =
  "SELECT ZTHUMBNAILIMAGEDATA AS thumbnail, ZIMAGEDATA AS image FROM ZABCDRECORD WHERE Z_PK = ?";

interface PhotoLocation {
  readonly databasePath: string;
  readonly record: number;
}

/** Every Contacts database: the local one and one per synced account under `Sources`. */
function databasePaths(addressBookRoot: string): ReadonlyArray<string> {
  const paths = [NodePath.join(addressBookRoot, DATABASE_NAME)];
  const sources = NodePath.join(addressBookRoot, "Sources");
  let entries: ReadonlyArray<string> = [];
  try {
    entries = NodeFs.readdirSync(sources);
  } catch {
    entries = [];
  }
  for (const entry of entries) paths.push(NodePath.join(sources, entry, DATABASE_NAME));
  return paths.filter((path) => NodeFs.existsSync(path));
}

function withDatabase<A>(path: string, use: (database: DatabaseSync) => A): A {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return use(database);
  } finally {
    database.close();
  }
}

/** Which addresses belong to a contact with a photo, and where that photo is. */
export function readPhotoIndex(addressBookRoot: string): ReadonlyMap<string, PhotoLocation> {
  const index = new Map<string, PhotoLocation>();
  for (const databasePath of databasePaths(addressBookRoot)) {
    try {
      withDatabase(databasePath, (database) => {
        for (const row of database.prepare(PHOTO_ADDRESSES_SQL).all()) {
          if (typeof row.address !== "string" || typeof row.record !== "number") continue;
          if (index.has(row.address)) continue;
          index.set(row.address, { databasePath, record: row.record });
        }
      });
    } catch {
      continue;
    }
  }
  return index;
}

/**
 * Contacts keeps a photo inline after a 0x01 byte, or after 0x02 names a file in the database's
 * external data folder.
 */
function photoBytes(databasePath: string, stored: unknown): Uint8Array | null {
  if (!(stored instanceof Uint8Array) || stored.length < 2) return null;
  if (stored[0] === INLINE_DATA) return stored.subarray(1);
  if (stored[0] !== EXTERNAL_DATA) return null;
  const name = new TextDecoder().decode(stored.subarray(1)).replace(/\0+$/, "");
  if (!/^[0-9A-F-]{36}$/i.test(name)) return null;
  const file = NodePath.join(
    NodePath.dirname(databasePath),
    `.${NodePath.basename(databasePath, ".abcddb")}_SUPPORT`,
    "_EXTERNAL_DATA",
    name,
  );
  try {
    return NodeFs.readFileSync(file);
  } catch {
    return null;
  }
}

/** The contact's thumbnail, or its full photo when there is no thumbnail. */
export function readPhoto(location: PhotoLocation): Uint8Array | null {
  try {
    return withDatabase(location.databasePath, (database) => {
      const row = database.prepare(PHOTO_SQL).get(location.record);
      if (row === undefined) return null;
      return (
        photoBytes(location.databasePath, row.thumbnail) ??
        photoBytes(location.databasePath, row.image)
      );
    });
  } catch {
    return null;
  }
}
