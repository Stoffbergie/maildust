// @effect-diagnostics nodeBuiltinImport:off -- Builds and applies deterministic macOS app bundle update packs.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import type * as NodeFSPromises from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { rawFs, rawFsPromises } from "./rawFs.ts";

export const APP_BUNDLE_ID = "dev.stoff.maildust";
export const APPLE_TEAM_ID = "8HFP39249L";
export const PINNED_CODESIGN_REQUIREMENT = `=identifier "${APP_BUNDLE_ID}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "${APPLE_TEAM_ID}"`;

const PACK_MAGIC = Buffer.from("MDPK", "ascii");
const PACK_FORMAT_VERSION = 1;
const PACK_HEADER_BYTES = 12;
const MAX_DECOMPRESSED_PACK_BYTES = 256 * 1024 * 1024;
const MACHO_64_LE_MAGIC = 0xfeedfacf;
const LC_CODE_SIGNATURE = 0x1d;
const MIN_PATCHABLE_BINARY_BYTES = 1024 * 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;

export interface DirPackEntry {
  readonly kind: "dir";
  readonly path: string;
  readonly mode: number;
}

export interface SymlinkPackEntry {
  readonly kind: "symlink";
  readonly path: string;
  readonly target: string;
}

export interface ReusePackEntry {
  readonly kind: "reuse";
  readonly path: string;
  readonly mode: number;
  readonly size: number;
  readonly sha256: string;
}

export interface PatchPackEntry {
  readonly kind: "patch";
  readonly path: string;
  readonly mode: number;
  readonly size: number;
  readonly fullSha256: string;
  readonly headerLen: number;
  readonly bodyOffset: number;
  readonly bodyLen: number;
  readonly bodySha256: string;
  readonly tailLen: number;
}

export interface FilePackEntry {
  readonly kind: "file";
  readonly path: string;
  readonly mode: number;
  readonly size: number;
  readonly sha256: string;
}

export type PackEntry =
  | DirPackEntry
  | SymlinkPackEntry
  | ReusePackEntry
  | PatchPackEntry
  | FilePackEntry;

export interface UpdatePackManifest {
  readonly version: string;
  readonly electronVersion: string;
  readonly entries: ReadonlyArray<PackEntry>;
}

export interface UpdateFeedAsset {
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
}

export interface UpdateFeed {
  readonly version: string;
  readonly releaseDate: string;
  readonly electronVersion: string;
  readonly pack: UpdateFeedAsset;
  readonly zip: UpdateFeedAsset;
}

export interface BuildUpdatePackOptions {
  readonly newAppPath: string;
  readonly pristineElectronPath: string;
  readonly version: string;
  readonly electronVersion: string;
  readonly outPackPath: string;
  readonly compressionLevel?: number;
}

export interface BuildUpdatePackResult {
  readonly packPath: string;
  readonly size: number;
  readonly sha256: string;
  readonly reusedFiles: number;
  readonly patchedFiles: number;
  readonly shippedFiles: number;
  readonly symlinkCount: number;
  readonly dirCount: number;
}

export interface ApplyUpdatePackOptions {
  readonly packBuffer: Buffer;
  readonly installedAppPath: string;
  readonly stagedAppPath: string;
}

export type ApplyUpdatePackResult =
  | {
      readonly ok: true;
      readonly version: string;
      readonly electronVersion: string;
      readonly reusedFiles: number;
      readonly patchedFiles: number;
      readonly shippedFiles: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

interface MachoSplit {
  readonly headerLen: number;
  readonly bodyOffset: number;
  readonly bodyLen: number;
  readonly tailOffset: number;
  readonly tailLen: number;
  readonly bodySha256: string;
}

export function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/, "");
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch };
}

export function isVersionNewer(candidate: string, current: string): boolean {
  const next = parseSemver(candidate);
  const prev = parseSemver(current);
  if (next === null || prev === null) return false;
  if (next.major !== prev.major) return next.major > prev.major;
  if (next.minor !== prev.minor) return next.minor > prev.minor;
  return next.patch > prev.patch;
}

export function sha256Buffer(buffer: Buffer): string {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

export function sha256FileRange(filePath: string, offset: number, length: number): string {
  const hash = NodeCrypto.createHash("sha256");
  const fd = rawFs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, Math.max(1, length)));
    let remaining = length;
    let position = offset;
    while (remaining > 0) {
      const toRead = Math.min(chunk.length, remaining);
      const bytesRead = rawFs.readSync(fd, chunk, 0, toRead, position);
      if (bytesRead <= 0) {
        throw new Error(`Unexpected EOF reading ${filePath} at offset ${position}`);
      }
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
      remaining -= bytesRead;
    }
  } finally {
    rawFs.closeSync(fd);
  }
  return hash.digest("hex");
}

export function sha256File(filePath: string): string {
  const size = rawFs.statSync(filePath).size;
  return sha256FileRange(filePath, 0, size);
}

export async function sha256FileRangeAsync(
  filePath: string,
  offset: number,
  length: number,
): Promise<string> {
  const hash = NodeCrypto.createHash("sha256");
  const handle = await rawFsPromises.open(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, Math.max(1, length)));
    let remaining = length;
    let position = offset;
    while (remaining > 0) {
      const toRead = Math.min(chunk.length, remaining);
      const { bytesRead } = await handle.read(chunk, 0, toRead, position);
      if (bytesRead <= 0) {
        throw new Error(`Unexpected EOF reading ${filePath} at offset ${position}`);
      }
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
      remaining -= bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

export async function sha256FileAsync(filePath: string): Promise<string> {
  const stat = await rawFsPromises.stat(filePath);
  return sha256FileRangeAsync(filePath, 0, stat.size);
}

function zstdDecompressAsync(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    NodeZlib.zstdDecompress(
      buffer,
      { maxOutputLength: MAX_DECOMPRESSED_PACK_BYTES },
      (error, result) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve(result);
      },
    );
  });
}

function readExactSlice(filePath: string, offset: number, length: number): Buffer {
  const out = Buffer.allocUnsafe(length);
  const fd = rawFs.openSync(filePath, "r");
  try {
    let written = 0;
    while (written < length) {
      const bytesRead = rawFs.readSync(fd, out, written, length - written, offset + written);
      if (bytesRead <= 0) {
        throw new Error(`Unexpected EOF reading slice from ${filePath}`);
      }
      written += bytesRead;
    }
  } finally {
    rawFs.closeSync(fd);
  }
  return out;
}

export function inspectMachoSignature(filePath: string, fileSize: number): MachoSplit | null {
  if (fileSize < MIN_PATCHABLE_BINARY_BYTES) return null;
  const fd = rawFs.openSync(filePath, "r");
  try {
    const machHeader = Buffer.allocUnsafe(32);
    if (rawFs.readSync(fd, machHeader, 0, 32, 0) < 32) return null;
    if (machHeader.readUInt32LE(0) !== MACHO_64_LE_MAGIC) return null;
    const ncmds = machHeader.readUInt32LE(16);
    const sizeofcmds = machHeader.readUInt32LE(20);
    const headerLen = 32 + sizeofcmds;
    if (sizeofcmds === 0 || headerLen >= fileSize || headerLen > 256 * 1024) return null;

    const commandsBuf = Buffer.allocUnsafe(sizeofcmds);
    if (rawFs.readSync(fd, commandsBuf, 0, sizeofcmds, 32) < sizeofcmds) return null;

    let offset = 0;
    let dataoff: number | null = null;
    for (let index = 0; index < ncmds; index += 1) {
      if (offset + 8 > sizeofcmds) return null;
      const cmd = commandsBuf.readUInt32LE(offset);
      const cmdsize = commandsBuf.readUInt32LE(offset + 4);
      if (cmdsize < 8 || offset + cmdsize > sizeofcmds) return null;
      if (cmd === LC_CODE_SIGNATURE && cmdsize >= 16) {
        dataoff = commandsBuf.readUInt32LE(offset + 8);
        break;
      }
      offset += cmdsize;
    }

    if (dataoff === null || dataoff <= headerLen || dataoff >= fileSize) return null;
    const bodyLen = dataoff - headerLen;
    const tailLen = fileSize - dataoff;
    if (bodyLen <= 0 || tailLen <= 0) return null;
    const bodySha256 = sha256FileRange(filePath, headerLen, bodyLen);
    return {
      headerLen,
      bodyOffset: headerLen,
      bodyLen,
      tailOffset: dataoff,
      tailLen,
      bodySha256,
    };
  } finally {
    rawFs.closeSync(fd);
  }
}

export function assertSafeRelativePath(relPath: string): void {
  if (
    relPath === "" ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0")
  ) {
    throw new Error(`Unsafe pack path: ${JSON.stringify(relPath)}`);
  }
  const segments = relPath.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new Error(`Unsafe pack path segment in ${JSON.stringify(relPath)}`);
    }
  }
}

function assertSafeSymlinkTarget(relPath: string, target: string): void {
  if (target === "" || target.startsWith("/") || target.includes("\0")) {
    throw new Error(`Unsafe symlink target ${JSON.stringify(target)} for ${relPath}`);
  }
  const resolved = NodePath.posix.normalize(
    NodePath.posix.join(NodePath.posix.dirname(relPath), target),
  );
  if (resolved === ".." || resolved.startsWith("../") || resolved.startsWith("/")) {
    throw new Error(`Symlink target ${JSON.stringify(target)} escapes bundle at ${relPath}`);
  }
}

function parentPrefixesOf(relPath: string): Array<string> {
  const segments = relPath.split("/");
  const prefixes: Array<string> = [];
  for (let index = 1; index < segments.length; index += 1) {
    prefixes.push(segments.slice(0, index).join("/"));
  }
  return prefixes;
}

function foldCasePath(relPath: string): string {
  return relPath.normalize("NFD").toLowerCase();
}

function assertSafeManifestTopology(entries: ReadonlyArray<PackEntry>): void {
  const seenPaths = new Set<string>();
  const symlinkPaths = new Set<string>();
  for (const entry of entries) {
    const folded = foldCasePath(entry.path);
    if (seenPaths.has(folded)) {
      throw new Error(`Duplicate pack entry path: ${entry.path}`);
    }
    seenPaths.add(folded);
    if (entry.kind === "symlink") {
      symlinkPaths.add(folded);
    }
  }
  for (const entry of entries) {
    for (const ancestor of parentPrefixesOf(entry.path)) {
      if (symlinkPaths.has(foldCasePath(ancestor))) {
        throw new Error(`Pack entry ${entry.path} traverses symlink ancestor ${ancestor}`);
      }
    }
  }
}

function resolveInsideRoot(rootDir: string, relPath: string): string {
  assertSafeRelativePath(relPath);
  const root = NodePath.resolve(rootDir);
  const full = NodePath.resolve(root, relPath);
  if (full !== root && !full.startsWith(`${root}${NodePath.sep}`)) {
    throw new Error(`Resolved path escapes root: ${relPath}`);
  }
  return full;
}

async function assertNoSymlinkAncestorsOnDisk(rootDir: string, relPath: string): Promise<void> {
  for (const ancestor of parentPrefixesOf(relPath)) {
    const full = resolveInsideRoot(rootDir, ancestor);
    let stat: NodeFS.Stats;
    try {
      stat = await rawFsPromises.lstat(full);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) {
      throw new Error(`Non-directory ancestor on disk at ${ancestor} for ${relPath}`);
    }
  }
}

function collectSortedPaths(rootDir: string, currentRel = ""): Array<string> {
  const dirPath = currentRel === "" ? rootDir : NodePath.join(rootDir, currentRel);
  const names = rawFs.readdirSync(dirPath).sort();
  const out: Array<string> = [];
  for (const name of names) {
    const rel = currentRel === "" ? name : `${currentRel}/${name}`;
    const full = NodePath.join(rootDir, rel);
    const stat = rawFs.lstatSync(full);
    out.push(rel);
    if (stat.isDirectory()) {
      out.push(...collectSortedPaths(rootDir, rel));
    }
  }
  return out;
}

function collectPristineHashes(pristineRoot: string): Set<string> {
  const hashes = new Set<string>();
  if (!rawFs.existsSync(pristineRoot)) return hashes;
  for (const rel of collectSortedPaths(pristineRoot)) {
    const full = NodePath.join(pristineRoot, rel);
    const stat = rawFs.lstatSync(full);
    if (stat.isFile()) {
      hashes.add(sha256File(full));
    }
  }
  return hashes;
}

async function copyFileCloneExclusiveAsync(
  sourcePath: string,
  destinationPath: string,
): Promise<void> {
  try {
    await rawFsPromises.copyFile(
      sourcePath,
      destinationPath,
      rawFs.constants.COPYFILE_FICLONE | rawFs.constants.COPYFILE_EXCL,
    );
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "EEXIST") throw error;
    await rawFsPromises.copyFile(sourcePath, destinationPath, rawFs.constants.COPYFILE_EXCL);
  }
}

async function assertPathDoesNotExist(targetPath: string, relPath: string): Promise<void> {
  try {
    await rawFsPromises.lstat(targetPath);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return;
    throw error;
  }
  throw new Error(`Unexpected existing path collision at ${relPath}`);
}

async function assertSymlinkResolvesInsideRoot(
  rootReal: string,
  symlinkPath: string,
  relPath: string,
): Promise<void> {
  const initialTarget = await rawFsPromises.readlink(symlinkPath);
  if (initialTarget === "" || initialTarget.startsWith("/") || initialTarget.includes("\0")) {
    throw new Error(`Unsafe symlink target at ${relPath}`);
  }
  let current = await rawFsPromises.realpath(NodePath.dirname(symlinkPath));
  const queue = initialTarget.split("/");
  let hops = 0;

  while (queue.length > 0) {
    const segment = queue.shift();
    if (segment === undefined || segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (current === rootReal || !current.startsWith(`${rootReal}${NodePath.sep}`)) {
        throw new Error(`Symlink target escapes staged bundle at ${relPath}`);
      }
      current = NodePath.dirname(current);
      if (current !== rootReal && !current.startsWith(`${rootReal}${NodePath.sep}`)) {
        throw new Error(`Symlink target escapes staged bundle at ${relPath}`);
      }
      continue;
    }
    const next = NodePath.join(current, segment);
    let stat: NodeFS.Stats | null = null;
    try {
      stat = await rawFsPromises.lstat(next);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") throw error;
    }
    if (stat !== null && stat.isSymbolicLink()) {
      hops += 1;
      if (hops > 40) {
        throw new Error(`Symlink loop detected at ${relPath}`);
      }
      const nextTarget = await rawFsPromises.readlink(next);
      if (nextTarget === "" || nextTarget.startsWith("/") || nextTarget.includes("\0")) {
        throw new Error(`Unsafe chained symlink target at ${relPath}`);
      }
      queue.unshift(...nextTarget.split("/"));
    } else {
      current = next;
    }
  }

  if (current !== rootReal && !current.startsWith(`${rootReal}${NodePath.sep}`)) {
    throw new Error(`Symlink target escapes staged bundle at ${relPath}`);
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function parsePackEntry(raw: unknown): PackEntry {
  if (!isObjectRecord(raw) || typeof raw["kind"] !== "string" || typeof raw["path"] !== "string") {
    throw new Error("Invalid pack entry");
  }
  assertSafeRelativePath(raw["path"]);
  switch (raw["kind"]) {
    case "dir": {
      if (!isNonNegativeSafeInt(raw["mode"])) throw new Error("Invalid dir entry mode");
      return { kind: "dir", path: raw["path"], mode: raw["mode"] & 0o777 };
    }
    case "symlink": {
      if (typeof raw["target"] !== "string") throw new Error("Invalid symlink target");
      assertSafeSymlinkTarget(raw["path"], raw["target"]);
      return { kind: "symlink", path: raw["path"], target: raw["target"] };
    }
    case "reuse": {
      if (
        !isNonNegativeSafeInt(raw["mode"]) ||
        !isNonNegativeSafeInt(raw["size"]) ||
        !isSha256Hex(raw["sha256"])
      ) {
        throw new Error(`Invalid reuse entry: ${raw["path"]}`);
      }
      return {
        kind: "reuse",
        path: raw["path"],
        mode: raw["mode"] & 0o777,
        size: raw["size"],
        sha256: raw["sha256"],
      };
    }
    case "patch": {
      if (
        !isNonNegativeSafeInt(raw["mode"]) ||
        !isNonNegativeSafeInt(raw["size"]) ||
        !isSha256Hex(raw["fullSha256"]) ||
        !isNonNegativeSafeInt(raw["headerLen"]) ||
        !isNonNegativeSafeInt(raw["bodyOffset"]) ||
        !isNonNegativeSafeInt(raw["bodyLen"]) ||
        !isSha256Hex(raw["bodySha256"]) ||
        !isNonNegativeSafeInt(raw["tailLen"])
      ) {
        throw new Error(`Invalid patch entry: ${raw["path"]}`);
      }
      return {
        kind: "patch",
        path: raw["path"],
        mode: raw["mode"] & 0o777,
        size: raw["size"],
        fullSha256: raw["fullSha256"],
        headerLen: raw["headerLen"],
        bodyOffset: raw["bodyOffset"],
        bodyLen: raw["bodyLen"],
        bodySha256: raw["bodySha256"],
        tailLen: raw["tailLen"],
      };
    }
    case "file": {
      if (
        !isNonNegativeSafeInt(raw["mode"]) ||
        !isNonNegativeSafeInt(raw["size"]) ||
        !isSha256Hex(raw["sha256"])
      ) {
        throw new Error(`Invalid file entry: ${raw["path"]}`);
      }
      return {
        kind: "file",
        path: raw["path"],
        mode: raw["mode"] & 0o777,
        size: raw["size"],
        sha256: raw["sha256"],
      };
    }
    default:
      throw new Error(`Unknown pack entry kind: ${raw["kind"]}`);
  }
}

export function parseUpdatePackManifest(rawPayload: Buffer): {
  readonly manifest: UpdatePackManifest;
  readonly dataOffset: number;
} {
  if (rawPayload.length < PACK_HEADER_BYTES) {
    throw new Error("Update pack is truncated");
  }
  if (!rawPayload.subarray(0, 4).equals(PACK_MAGIC)) {
    throw new Error("Invalid update pack magic");
  }
  const formatVersion = rawPayload.readUInt32BE(4);
  if (formatVersion !== PACK_FORMAT_VERSION) {
    throw new Error(`Unsupported update pack format version: ${formatVersion}`);
  }
  const manifestLength = rawPayload.readUInt32BE(8);
  const dataOffset = PACK_HEADER_BYTES + manifestLength;
  if (manifestLength === 0 || dataOffset > rawPayload.length) {
    throw new Error("Invalid update pack manifest length");
  }
  const parsed: unknown = JSON.parse(
    rawPayload.subarray(PACK_HEADER_BYTES, dataOffset).toString("utf8"),
  );
  if (
    !isObjectRecord(parsed) ||
    typeof parsed["version"] !== "string" ||
    typeof parsed["electronVersion"] !== "string" ||
    !Array.isArray(parsed["entries"])
  ) {
    throw new Error("Invalid update pack manifest");
  }
  const entries = parsed["entries"].map(parsePackEntry);
  assertSafeManifestTopology(entries);
  return {
    manifest: {
      version: parsed["version"],
      electronVersion: parsed["electronVersion"],
      entries,
    },
    dataOffset,
  };
}

function parseFeedAsset(raw: unknown): UpdateFeedAsset | null {
  if (!isObjectRecord(raw)) return null;
  if (
    typeof raw["url"] !== "string" ||
    raw["url"].trim() === "" ||
    !isNonNegativeSafeInt(raw["size"]) ||
    !isSha256Hex(raw["sha256"])
  ) {
    return null;
  }
  return { url: raw["url"], size: raw["size"], sha256: raw["sha256"] };
}

export function parseUpdateFeed(raw: unknown): UpdateFeed | null {
  if (!isObjectRecord(raw)) return null;
  if (
    typeof raw["version"] !== "string" ||
    parseSemver(raw["version"]) === null ||
    typeof raw["releaseDate"] !== "string" ||
    typeof raw["electronVersion"] !== "string"
  ) {
    return null;
  }
  const pack = parseFeedAsset(raw["pack"]);
  const zip = parseFeedAsset(raw["zip"]);
  if (pack === null || zip === null) return null;
  return {
    version: raw["version"],
    releaseDate: raw["releaseDate"],
    electronVersion: raw["electronVersion"],
    pack,
    zip,
  };
}

/** Builds a version-independent `.pack.zst` update archive from a signed `Maildust.app` bundle. */
export function buildUpdatePack(options: BuildUpdatePackOptions): BuildUpdatePackResult {
  const pristineHashes = collectPristineHashes(options.pristineElectronPath);
  const entries: Array<PackEntry> = [];
  const dataChunks: Array<Buffer> = [];
  let reusedFiles = 0;
  let patchedFiles = 0;
  let shippedFiles = 0;
  let symlinkCount = 0;
  let dirCount = 0;

  for (const rel of collectSortedPaths(options.newAppPath)) {
    assertSafeRelativePath(rel);
    const full = NodePath.join(options.newAppPath, rel);
    const stat = rawFs.lstatSync(full);
    if (stat.isDirectory()) {
      entries.push({ kind: "dir", path: rel, mode: stat.mode & 0o777 });
      dirCount += 1;
      continue;
    }
    if (stat.isSymbolicLink()) {
      const target = rawFs.readlinkSync(full);
      assertSafeSymlinkTarget(rel, target);
      entries.push({ kind: "symlink", path: rel, target });
      symlinkCount += 1;
      continue;
    }
    if (!stat.isFile()) {
      throw new Error(`Unsupported file type in bundle: ${rel}`);
    }
    const mode = stat.mode & 0o777;
    const size = stat.size;
    const split = rel.startsWith("Contents/Frameworks/") ? inspectMachoSignature(full, size) : null;
    if (split !== null) {
      const headerBytes = readExactSlice(full, 0, split.headerLen);
      const tailBytes = readExactSlice(full, split.tailOffset, split.tailLen);
      entries.push({
        kind: "patch",
        path: rel,
        mode,
        size,
        fullSha256: sha256File(full),
        headerLen: split.headerLen,
        bodyOffset: split.bodyOffset,
        bodyLen: split.bodyLen,
        bodySha256: split.bodySha256,
        tailLen: split.tailLen,
      });
      dataChunks.push(headerBytes, tailBytes);
      patchedFiles += 1;
      continue;
    }
    const fileSha = sha256File(full);
    if (pristineHashes.has(fileSha)) {
      entries.push({ kind: "reuse", path: rel, mode, size, sha256: fileSha });
      reusedFiles += 1;
      continue;
    }
    const fileBytes = rawFs.readFileSync(full);
    entries.push({ kind: "file", path: rel, mode, size: fileBytes.length, sha256: fileSha });
    dataChunks.push(fileBytes);
    shippedFiles += 1;
  }

  const manifest: UpdatePackManifest = {
    version: options.version,
    electronVersion: options.electronVersion,
    entries,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  const header = Buffer.allocUnsafe(PACK_HEADER_BYTES);
  PACK_MAGIC.copy(header, 0);
  header.writeUInt32BE(PACK_FORMAT_VERSION, 4);
  header.writeUInt32BE(manifestBytes.length, 8);

  const uncompressed = Buffer.concat([header, manifestBytes, ...dataChunks]);
  const compressed = NodeZlib.zstdCompressSync(uncompressed, {
    params: {
      [NodeZlib.constants.ZSTD_c_compressionLevel]: options.compressionLevel ?? 19,
    },
  });

  rawFs.mkdirSync(NodePath.dirname(options.outPackPath), { recursive: true });
  rawFs.writeFileSync(options.outPackPath, compressed);
  return {
    packPath: options.outPackPath,
    size: compressed.length,
    sha256: sha256Buffer(compressed),
    reusedFiles,
    patchedFiles,
    shippedFiles,
    symlinkCount,
    dirCount,
  };
}

async function writeFullyAndSyncAsync(
  filePath: string,
  bytes: Buffer,
  mode: number,
): Promise<void> {
  const handle = await rawFsPromises.open(filePath, "wx", mode);
  try {
    let written = 0;
    while (written < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, written, bytes.length - written, written);
      written += bytesWritten;
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rawFsPromises.chmod(filePath, mode);
}

async function writeAllAtOffsetAsync(
  handle: NodeFSPromises.FileHandle,
  bytes: Buffer,
  offset: number,
): Promise<void> {
  let written = 0;
  while (written < bytes.length) {
    const { bytesWritten } = await handle.write(
      bytes,
      written,
      bytes.length - written,
      offset + written,
    );
    written += bytesWritten;
  }
}

/** Reconstructs the target `.app` bundle asynchronously off the main thread into `stagedAppPath`. */
export async function applyUpdatePack(
  options: ApplyUpdatePackOptions,
): Promise<ApplyUpdatePackResult> {
  const rawPayload = await zstdDecompressAsync(options.packBuffer);
  const { manifest, dataOffset } = parseUpdatePackManifest(rawPayload);

  for (const entry of manifest.entries) {
    if (entry.kind === "reuse") {
      try {
        await assertNoSymlinkAncestorsOnDisk(options.installedAppPath, entry.path);
      } catch {
        return { ok: false, reason: `Unsafe installed ancestor for ${entry.path}` };
      }
      const installedPath = resolveInsideRoot(options.installedAppPath, entry.path);
      let stat: NodeFS.Stats;
      try {
        stat = await rawFsPromises.lstat(installedPath);
      } catch {
        return { ok: false, reason: `Missing reusable file: ${entry.path}` };
      }
      if (!stat.isFile() || stat.size !== entry.size) {
        return { ok: false, reason: `Reusable file size mismatch: ${entry.path}` };
      }
      if ((await sha256FileAsync(installedPath)) !== entry.sha256) {
        return { ok: false, reason: `Reusable file hash mismatch: ${entry.path}` };
      }
    } else if (entry.kind === "patch") {
      try {
        await assertNoSymlinkAncestorsOnDisk(options.installedAppPath, entry.path);
      } catch {
        return { ok: false, reason: `Unsafe installed ancestor for ${entry.path}` };
      }
      const installedPath = resolveInsideRoot(options.installedAppPath, entry.path);
      let stat: NodeFS.Stats;
      try {
        stat = await rawFsPromises.lstat(installedPath);
      } catch {
        return { ok: false, reason: `Missing patchable binary: ${entry.path}` };
      }
      if (!stat.isFile() || stat.size < entry.bodyOffset + entry.bodyLen) {
        return { ok: false, reason: `Patchable binary too small: ${entry.path}` };
      }
      const bodyHash = await sha256FileRangeAsync(installedPath, entry.bodyOffset, entry.bodyLen);
      if (bodyHash !== entry.bodySha256) {
        return { ok: false, reason: `Patchable binary body mismatch: ${entry.path}` };
      }
    }
  }

  await rawFsPromises.rm(options.stagedAppPath, { recursive: true, force: true });
  await rawFsPromises.mkdir(options.stagedAppPath, { recursive: true, mode: 0o755 });
  const stagedRealRoot = await rawFsPromises.realpath(options.stagedAppPath);

  let cursor = dataOffset;
  let reusedFiles = 0;
  let patchedFiles = 0;
  let shippedFiles = 0;
  const dirModes: Array<{ readonly path: string; readonly mode: number }> = [];
  const pendingSymlinks: Array<SymlinkPackEntry> = [];

  try {
    for (const entry of manifest.entries) {
      if (entry.kind === "symlink") {
        pendingSymlinks.push(entry);
        continue;
      }
      const dest = resolveInsideRoot(options.stagedAppPath, entry.path);
      await assertNoSymlinkAncestorsOnDisk(options.stagedAppPath, entry.path);
      const parentDir = NodePath.dirname(dest);
      await rawFsPromises.mkdir(parentDir, { recursive: true, mode: 0o755 });
      const parentReal = await rawFsPromises.realpath(parentDir);
      if (
        parentReal !== stagedRealRoot &&
        !parentReal.startsWith(`${stagedRealRoot}${NodePath.sep}`)
      ) {
        throw new Error(`Staged parent escapes root: ${entry.path}`);
      }

      switch (entry.kind) {
        case "dir": {
          await assertPathDoesNotExist(dest, entry.path);
          await rawFsPromises.mkdir(dest, { recursive: false, mode: 0o755 });
          dirModes.push({ path: dest, mode: entry.mode });
          break;
        }
        case "reuse": {
          await assertPathDoesNotExist(dest, entry.path);
          const installedPath = resolveInsideRoot(options.installedAppPath, entry.path);
          await copyFileCloneExclusiveAsync(installedPath, dest);
          await rawFsPromises.chmod(dest, entry.mode);
          reusedFiles += 1;
          break;
        }
        case "patch": {
          if (cursor + entry.headerLen + entry.tailLen > rawPayload.length) {
            throw new Error(`Truncated patch payload for ${entry.path}`);
          }
          const headerBytes = rawPayload.subarray(cursor, cursor + entry.headerLen);
          cursor += entry.headerLen;
          const tailBytes = rawPayload.subarray(cursor, cursor + entry.tailLen);
          cursor += entry.tailLen;

          await assertPathDoesNotExist(dest, entry.path);
          const installedPath = resolveInsideRoot(options.installedAppPath, entry.path);
          await copyFileCloneExclusiveAsync(installedPath, dest);
          const handle = await rawFsPromises.open(dest, "r+");
          try {
            await writeAllAtOffsetAsync(handle, headerBytes, 0);
            await writeAllAtOffsetAsync(handle, tailBytes, entry.bodyOffset + entry.bodyLen);
            await handle.truncate(entry.size);
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rawFsPromises.chmod(dest, entry.mode);
          if ((await sha256FileAsync(dest)) !== entry.fullSha256) {
            throw new Error(`Patched file checksum mismatch: ${entry.path}`);
          }
          patchedFiles += 1;
          break;
        }
        case "file": {
          if (cursor + entry.size > rawPayload.length) {
            throw new Error(`Truncated file payload for ${entry.path}`);
          }
          const fileBytes = rawPayload.subarray(cursor, cursor + entry.size);
          cursor += entry.size;
          if (sha256Buffer(fileBytes) !== entry.sha256) {
            throw new Error(`Shipped file checksum mismatch: ${entry.path}`);
          }
          await assertPathDoesNotExist(dest, entry.path);
          await writeFullyAndSyncAsync(dest, fileBytes, entry.mode);
          shippedFiles += 1;
          break;
        }
      }
    }

    if (cursor !== rawPayload.length) {
      throw new Error(`Unexpected trailing bytes in update pack: ${rawPayload.length - cursor}`);
    }

    for (const symlinkEntry of pendingSymlinks) {
      const dest = resolveInsideRoot(options.stagedAppPath, symlinkEntry.path);
      await assertNoSymlinkAncestorsOnDisk(options.stagedAppPath, symlinkEntry.path);
      const parentDir = NodePath.dirname(dest);
      await rawFsPromises.mkdir(parentDir, { recursive: true, mode: 0o755 });
      const parentReal = await rawFsPromises.realpath(parentDir);
      if (
        parentReal !== stagedRealRoot &&
        !parentReal.startsWith(`${stagedRealRoot}${NodePath.sep}`)
      ) {
        throw new Error(`Staged symlink parent escapes root: ${symlinkEntry.path}`);
      }
      await assertPathDoesNotExist(dest, symlinkEntry.path);
      await rawFsPromises.symlink(symlinkEntry.target, dest);
    }

    for (const symlinkEntry of pendingSymlinks) {
      const dest = resolveInsideRoot(options.stagedAppPath, symlinkEntry.path);
      await assertSymlinkResolvesInsideRoot(stagedRealRoot, dest, symlinkEntry.path);
    }

    for (let index = dirModes.length - 1; index >= 0; index -= 1) {
      const dir = dirModes[index];
      if (dir !== undefined) {
        await rawFsPromises.chmod(dir.path, dir.mode);
      }
    }
  } catch (error: unknown) {
    await rawFsPromises
      .rm(options.stagedAppPath, { recursive: true, force: true })
      .catch(() => undefined);
    throw error;
  }

  return {
    ok: true,
    version: manifest.version,
    electronVersion: manifest.electronVersion,
    reusedFiles,
    patchedFiles,
    shippedFiles,
  };
}
