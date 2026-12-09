// @effect-diagnostics nodeBuiltinImport:off -- The entry point reads its bootstrap before the runtime starts.
import * as NodeFS from "node:fs";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { ServerBootstrap } from "@maildust/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Server from "./server.ts";

const BOOTSTRAP_FD_FLAG = "--bootstrap-fd";
const EXIT_ON_STDIN_CLOSE_FLAG = "--exit-on-stdin-close";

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
  });
});

const argv = process.argv.slice(2);
const bootstrap = readBootstrap(argv);
const server = Layer.launch(Server.layer(bootstrap));
const lifecycleWatch = argv.includes(EXIT_ON_STDIN_CLOSE_FLAG)
  ? stdinClosed
  : parentExited(process.ppid);
const program = bootstrap === undefined ? server : Effect.raceFirst(server, lifecycleWatch);

NodeRuntime.runMain(program);
