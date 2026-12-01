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
