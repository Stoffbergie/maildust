// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Runs once at startup before Effect server binds its port.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { LocalEndpointOwner } from "@maildust/contracts";

const REAL_ENDPOINT_FILE = "local-endpoint.json";
const SAMPLE_ENDPOINT_FILE = "local-endpoint-sample.json";
const HEALTH_TIMEOUT_MILLIS = 1_000;
const HANDOVER_WAIT_ATTEMPTS = 30;
const HANDOVER_POLL_MILLIS = 100;

interface ParsedEndpoint {
  readonly host: string;
  readonly port: number;
  readonly pid: number | null;
  readonly owner: LocalEndpointOwner | null;
}

interface HealthReply {
  readonly ok: boolean;
  readonly owner: LocalEndpointOwner | null;
  readonly pid: number | null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseLoopbackUrl(raw: string): { readonly host: string; readonly port: number } | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:") return null;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return null;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host: "127.0.0.1", port };
  } catch {
    return null;
  }
}

function readExistingEndpoint(isFake: boolean): ParsedEndpoint | null {
  const home = process.env.HOME || NodeOS.homedir();
  const fileName = isFake ? SAMPLE_ENDPOINT_FILE : REAL_ENDPOINT_FILE;
  const path = NodePath.join(home, "Library", "Application Support", "Maildust", fileName);
  let raw: string;
  try {
    raw = NodeFS.readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.url !== "string") return null;
  const address = parseLoopbackUrl(record.url);
  if (address === null) return null;
  const pid =
    typeof record.pid === "number" && Number.isInteger(record.pid) && record.pid > 0
      ? record.pid
      : null;
  const owner: LocalEndpointOwner | null =
    record.owner === "app" || record.owner === "helper" ? record.owner : null;
  return { ...address, pid, owner };
}

function fetchHealth(host: string, port: number): Promise<HealthReply | null> {
  return new Promise((resolve) => {
    const req = NodeHttp.request(
      { host, port, path: "/health", method: "GET", timeout: HEALTH_TIMEOUT_MILLIS },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body) as Record<string, unknown>;
            const owner: LocalEndpointOwner | null =
              parsed.owner === "app" || parsed.owner === "helper" ? parsed.owner : null;
            const pid =
              typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0
                ? parsed.pid
                : null;
            resolve({ ok: parsed.ok === true, owner, pid });
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

function waitMillis(millis: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, millis);
  });
}

/**
 * Coordinates endpoint ownership between `Maildust.app` and `Maildust Helper.app`:
 * - A helper starting while another healthy server already owns the endpoint returns `"alreadyRunning"`
 *   so the caller exits quietly without disturbing it.
 * - The full app starting while a verified helper owns the endpoint asks that helper to exit cleanly
 *   before taking over the endpoint. Ownership is verified through `/health` before signalling the pid
 *   so a stale pid recycled by the OS is never signalled.
 */
export async function coordinateEndpointHandover(
  owner: LocalEndpointOwner,
  isFake: boolean,
): Promise<"proceed" | "alreadyRunning"> {
  const existing = readExistingEndpoint(isFake);
  if (existing === null) return "proceed";

  const health = await fetchHealth(existing.host, existing.port);
  if (health === null || !health.ok) return "proceed";

  if (owner === "helper") {
    return "alreadyRunning";
  }

  if (
    existing.owner === "helper" &&
    health.owner === "helper" &&
    existing.pid !== null &&
    health.pid === existing.pid &&
    existing.pid !== process.pid
  ) {
    try {
      process.kill(existing.pid, "SIGTERM");
    } catch {
      return "proceed";
    }
    for (let attempt = 0; attempt < HANDOVER_WAIT_ATTEMPTS; attempt += 1) {
      if (!isProcessAlive(existing.pid)) break;
      await waitMillis(HANDOVER_POLL_MILLIS);
    }
  }

  return "proceed";
}
