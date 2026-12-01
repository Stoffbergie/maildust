// @effect-diagnostics nodeBuiltinImport:off -- Describing a file reads small slices of it at known offsets.
import * as NodeFS from "node:fs";

/** A file read by slices, so describing it never needs all of it in memory. */
export interface RandomAccess {
  readonly size: number;
  /** Up to `length` bytes from `offset`; fewer at the end of the file. */
  readonly read: (offset: number, length: number) => Uint8Array;
}

export function bytesAccess(bytes: Uint8Array): RandomAccess {
  return {
    size: bytes.length,
    read: (offset, length) => {
      const start = Math.max(0, Math.min(offset, bytes.length));
      return bytes.subarray(start, Math.min(bytes.length, start + Math.max(0, length)));
    },
  };
}

/** Opens a file for slice reads, hands it to `use`, and closes it whatever happens. */
export function withFileAccess<A>(path: string, use: (access: RandomAccess) => A): A | null {
  let descriptor: number | null = null;
  try {
    descriptor = NodeFS.openSync(path, "r");
    const opened = descriptor;
    const size = NodeFS.fstatSync(opened).size;
    return use({
      size,
      read: (offset, length) => {
        const start = Math.max(0, Math.min(offset, size));
        const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - start)));
        const count = NodeFS.readSync(opened, buffer, 0, buffer.length, start);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, count);
      },
    });
  } catch {
    return null;
  } finally {
    if (descriptor !== null) NodeFS.closeSync(descriptor);
  }
}

/** macOS's flag refusing a symbolic link anywhere in the path; Node does not name it. */
const O_NOFOLLOW_ANY = 0x20000000;

function sameFile(left: NodeFS.Stats, right: NodeFS.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/**
 * Reads a file a confined tool wrote, trusting nothing about it. Node cannot open a file relative
 * to an open folder, so the job folder is held open instead, and its path must name that same
 * folder before the file is opened and again after it is read. The file is opened refusing a link
 * anywhere in its path and without waiting on a pipe, and must be a regular file with one name, on
 * the folder's volume and no larger than the limit. Anything else reads as nothing. The sandbox
 * already keeps the tool from replacing the folder itself; this is the second lock.
 */
export function readToolOutput(
  jobDirectory: string,
  name: string,
  limitBytes: number,
): Uint8Array | null {
  let folder: number | null = null;
  let file: number | null = null;
  try {
    const folderFlags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | O_NOFOLLOW_ANY;
    folder = NodeFS.openSync(jobDirectory, folderFlags);
    const held = NodeFS.fstatSync(folder);
    if (!sameFile(held, NodeFS.lstatSync(jobDirectory))) return null;
    const fileFlags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | O_NOFOLLOW_ANY;
    file = NodeFS.openSync(`${jobDirectory}/${name}`, fileFlags);
    const info = NodeFS.fstatSync(file);
    const isPlainFile = info.isFile() && info.nlink === 1 && info.dev === held.dev;
    if (!isPlainFile || info.size > limitBytes) return null;
    const buffer = Buffer.alloc(info.size);
    const count = NodeFS.readSync(file, buffer, 0, info.size, 0);
    if (!sameFile(held, NodeFS.lstatSync(jobDirectory))) return null;
    return new Uint8Array(buffer.buffer, buffer.byteOffset, count);
  } catch {
    return null;
  } finally {
    if (file !== null) NodeFS.closeSync(file);
    if (folder !== null) NodeFS.closeSync(folder);
  }
}
