// @effect-diagnostics nodeBuiltinImport:off -- The entry point reads its bootstrap, binds ephemeral helper ports and coordinates handover before the runtime starts.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { ServerBootstrap, type LocalEndpointOwner } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import {
  LOOPBACK_HOST,
  ServerConfig,
  resolveStoreAdapter,
  type ServerRuntimeOptions,
} from "./config.ts";
import { coordinateEndpointHandover } from "./localAccess/endpointHandover.ts";
import * as Server from "./server.ts";
import { ServerActivity } from "./serverActivity.ts";

const BOOTSTRAP_FD_FLAG = "--bootstrap-fd";
const EXIT_ON_STDIN_CLOSE_FLAG = "--exit-on-stdin-close";
const OWNER_FLAG = "--owner";
const IDLE_EXIT_SECONDS_FLAG = "--idle-exit-seconds";
const AUTO_PORT_FLAG = "--auto-port";

const decodeBootstrap = Schema.decodeUnknownSync(Schema.fromJsonString(ServerBootstrap));

function readBootstrap(argv: ReadonlyArray<string>): ServerBootstrap | undefined {
  const flagIndex = argv.indexOf(BOOTSTRAP_FD_FLAG);
  if (flagIndex === -1) return undefined;
  const fd = Number(argv[flagIndex + 1]);
  if (!Number.isInteger(fd) || fd < 3) {
    throw new Error(`${BOOTSTRAP_FD_FLAG} needs a descriptor of 3 or more.`);
  }
  return decodeBootstrap(NodeFS.readFileSync(fd, "utf8"));
}

function readOwnerFlag(argv: ReadonlyArray<string>): LocalEndpointOwner | undefined {
  const flagIndex = argv.indexOf(OWNER_FLAG);
  if (flagIndex === -1) return undefined;
  const value = argv[flagIndex + 1];
  if (value === "app" || value === "helper") return value;
  throw new Error(`${OWNER_FLAG} must be 'app' or 'helper'.`);
}

function readIdleExitSeconds(argv: ReadonlyArray<string>): number | undefined {
  const flagIndex = argv.indexOf(IDLE_EXIT_SECONDS_FLAG);
  if (flagIndex === -1) return undefined;
  const seconds = Number(argv[flagIndex + 1]);
  if (!Number.isInteger(seconds) || seconds < 0) {
    throw new Error(`${IDLE_EXIT_SECONDS_FLAG} needs a non-negative integer.`);
  }
  return seconds;
}

function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = NodeNet.createServer();
    probe.once("error", reject);
    probe.listen(0, LOOPBACK_HOST, () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Completes once the process that launched this server is gone, so the server never outlives the app. */
const parentExited = (parentPid: number) =>
  Effect.sync(() => isProcessAlive(parentPid)).pipe(
    Effect.repeat({ while: (alive) => alive, schedule: Schedule.spaced("10 seconds") }),
    Effect.asVoid,
  );

/** Completes with zero timers once the parent closes the stdin pipe on exit or crash. */
const stdinClosed = Effect.callback<void>((resume) => {
  const onExit = () => resume(Effect.void);
  process.stdin.once("end", onExit);
  process.stdin.once("close", onExit);
  process.stdin.resume();
  return Effect.sync(() => {
    process.stdin.off("end", onExit);
    process.stdin.off("close", onExit);
    process.stdin.pause();
    process.stdin.unref();
  });
});

async function start(): Promise<void> {
  const argv = process.argv.slice(2);
  const bootstrap = readBootstrap(argv);
  const ownerFlag = readOwnerFlag(argv);
  const idleExitFlag = readIdleExitSeconds(argv);
  const owner: LocalEndpointOwner =
    ownerFlag ?? (process.env.MAILDUST_OWNER === "helper" ? "helper" : "app");
  const isFakeStore = resolveStoreAdapter(process.env) === "fake";

  const handover = await coordinateEndpointHandover(owner, isFakeStore);
  if (handover === "alreadyRunning") {
    return;
  }

  let port: number | undefined;
  if (
    bootstrap === undefined &&
    (argv.includes(AUTO_PORT_FLAG) ||
      (owner === "helper" && (process.env.MAILDUST_PORT ?? "").trim() === ""))
  ) {
    port = await findFreeLoopbackPort();
  }

  let token: string | undefined;
  if (bootstrap === undefined && owner === "helper" && (process.env.MAILDUST_TOKEN ?? "") === "") {
    token = NodeCrypto.randomBytes(32).toString("base64url");
  }

  const runtimeOptions: ServerRuntimeOptions = {
    ...(port === undefined ? {} : { port }),
    ...(token === undefined ? {} : { token }),
    ...(ownerFlag === undefined ? {} : { owner: ownerFlag }),
    ...(idleExitFlag === undefined ? {} : { idleExitSeconds: idleExitFlag }),
  };

  const exitOnStdinClose = argv.includes(EXIT_ON_STDIN_CLOSE_FLAG);

  const serverProgram = Effect.scoped(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const activity = yield* ServerActivity;
      const watches: Array<Effect.Effect<void>> = [];
      if (exitOnStdinClose) {
        watches.push(stdinClosed);
      } else if (bootstrap !== undefined) {
        watches.push(parentExited(process.ppid));
      }
      if (config.idleExitSeconds > 0) {
        watches.push(activity.waitUntilIdle(config.idleExitSeconds * 1_000));
      }
      if (watches.length === 0) {
        return yield* Effect.never;
      }
      return yield* Effect.raceAll(watches);
    }).pipe(Effect.provide(Server.layer(bootstrap, runtimeOptions))),
  );

  NodeRuntime.runMain(serverProgram);
}

await start();
