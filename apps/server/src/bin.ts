// @effect-diagnostics nodeBuiltinImport:off -- The entry point reads its bootstrap before the runtime starts.
import * as NodeFS from "node:fs";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { ServerBootstrap } from "@mailbridge/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Server from "./server.ts";

const BOOTSTRAP_FD_FLAG = "--bootstrap-fd";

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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Completes once the process that launched this server is gone, so the server never outlives the app. */
const parentExited = (parentPid: number) =>
  Effect.sync(() => isProcessAlive(parentPid)).pipe(
    Effect.repeat({ while: (alive) => alive, schedule: Schedule.spaced("2 seconds") }),
    Effect.asVoid,
  );

const bootstrap = readBootstrap(process.argv.slice(2));
const server = Layer.launch(Server.layer(bootstrap));
const program =
  bootstrap === undefined ? server : Effect.raceFirst(server, parentExited(process.ppid));

NodeRuntime.runMain(program);
