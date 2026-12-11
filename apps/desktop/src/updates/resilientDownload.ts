// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off -- Resilient Range-resuming HTTPS downloader for app updates.
import * as NodeFSPromises from "node:fs/promises";
import * as NodePath from "node:path";

import { sha256FileAsync } from "./updatePack.ts";

export interface ResilientDownloadOptions {
  readonly url: string;
  readonly destinationPath: string;
  readonly expectedSha256: string;
  readonly expectedSize: number;
  readonly stallTimeoutMs?: number;
  readonly maxAttempts?: number;
  readonly onProgress?: (percent: number) => void;
  readonly signal?: AbortSignal;
  readonly fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}

const DEFAULT_STALL_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_ATTEMPTS = 4;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Download cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Download cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseContentRangeStart(header: string | null): number | null {
  if (header === null) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  return Number.isSafeInteger(start) && start >= 0 ? start : null;
}

async function writeChunkFully(
  handle: NodeFSPromises.FileHandle,
  chunk: Uint8Array,
): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset);
    offset += bytesWritten;
  }
}

/** Downloads a release asset with Range resume, stall detection, and SHA-256 verification. */
export async function downloadFileResilient(options: ResilientDownloadOptions): Promise<void> {
  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const fetchImpl = options.fetchFn ?? fetch;
  const partPath = `${options.destinationPath}.part`;

  await NodeFSPromises.mkdir(NodePath.dirname(options.destinationPath), { recursive: true });
  await NodeFSPromises.rm(partPath, { force: true });

  let lastError: unknown = new Error("Download failed");
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      await NodeFSPromises.rm(partPath, { force: true });
      throw new Error("Download cancelled");
    }

    let existingBytes = 0;
    try {
      existingBytes = (await NodeFSPromises.stat(partPath)).size;
      if (existingBytes > options.expectedSize) {
        await NodeFSPromises.rm(partPath, { force: true });
        existingBytes = 0;
      }
    } catch {
      existingBytes = 0;
    }

    if (existingBytes === options.expectedSize && options.expectedSize > 0) {
      if ((await sha256FileAsync(partPath)) === options.expectedSha256) {
        await NodeFSPromises.rename(partPath, options.destinationPath);
        return;
      }
      await NodeFSPromises.rm(partPath, { force: true });
      existingBytes = 0;
    }

    const attemptController = new AbortController();
    let stalled = false;
    const resetStallTimer = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        attemptController.abort();
      }, stallTimeoutMs);
    };
    let stallTimer = setTimeout(() => {
      stalled = true;
      attemptController.abort();
    }, stallTimeoutMs);

    const onOuterAbort = () => attemptController.abort();
    options.signal?.addEventListener("abort", onOuterAbort, { once: true });

    let handle: NodeFSPromises.FileHandle | null = null;
    try {
      const headers: Record<string, string> = {
        "Cache-Control": "no-cache",
      };
      if (existingBytes > 0) {
        headers["Range"] = `bytes=${existingBytes}-`;
      }
      const response = await fetchImpl(options.url, {
        headers,
        redirect: "follow",
        signal: attemptController.signal,
      });

      if (response.status === 416) {
        await NodeFSPromises.rm(partPath, { force: true });
        throw new Error("Server rejected byte range (HTTP 416)");
      }
      if (!response.ok || response.body === null) {
        throw new Error(`HTTP ${response.status} downloading ${options.url}`);
      }

      let received = 0;
      if (response.status === 206 && existingBytes > 0) {
        const rangeStart = parseContentRangeStart(response.headers.get("content-range"));
        if (rangeStart !== existingBytes) {
          await NodeFSPromises.rm(partPath, { force: true });
          throw new Error(
            `Unexpected Content-Range start (${rangeStart ?? "missing"} !== ${existingBytes})`,
          );
        }
        handle = await NodeFSPromises.open(partPath, "a");
        received = existingBytes;
      } else {
        handle = await NodeFSPromises.open(partPath, "w");
        received = 0;
      }

      const contentLength = Number(response.headers.get("content-length") ?? "0");
      let totalBytes = 0;
      if (options.expectedSize > 0) {
        totalBytes = options.expectedSize;
      } else if (contentLength > 0) {
        totalBytes = received + contentLength;
      }

      const reader = response.body.getReader();
      let lastReportedPercent = -1;
      while (true) {
        resetStallTimer();
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        await writeChunkFully(handle, value);
        received += value.byteLength;
        if (totalBytes > 0 && options.onProgress !== undefined) {
          const percent = Math.min(99, Math.max(0, Math.round((received / totalBytes) * 100)));
          if (percent !== lastReportedPercent) {
            lastReportedPercent = percent;
            options.onProgress(percent);
          }
        }
      }

      await handle.sync();
      await handle.close();
      handle = null;

      const actualSize = (await NodeFSPromises.stat(partPath)).size;
      if (options.expectedSize > 0 && actualSize !== options.expectedSize) {
        throw new Error(`Download ended early (${actualSize} of ${options.expectedSize} bytes)`);
      }

      const actualSha = await sha256FileAsync(partPath);
      if (actualSha !== options.expectedSha256) {
        await NodeFSPromises.rm(partPath, { force: true });
        throw new Error("Downloaded update failed SHA-256 verification");
      }

      await NodeFSPromises.rename(partPath, options.destinationPath);
      return;
    } catch (error: unknown) {
      if (handle !== null) {
        try {
          await handle.sync();
        } catch {}
        try {
          await handle.close();
        } catch {}
      }
      lastError = stalled
        ? new Error(`Download stalled for ${Math.round(stallTimeoutMs / 1000)}s`)
        : error;
      if (options.signal?.aborted) {
        await NodeFSPromises.rm(partPath, { force: true });
        throw new Error("Download cancelled");
      }
      if (attempt < maxAttempts) {
        await sleep(Math.min(4_000, 1_000 * 2 ** (attempt - 1)), options.signal);
      }
    } finally {
      clearTimeout(stallTimer);
      options.signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  await NodeFSPromises.rm(partPath, { force: true });
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
