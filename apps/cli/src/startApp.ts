import { LocalAccessError } from "@maildust/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { URL_VARIABLE, endpointUrl } from "./connection.ts";

const START_SECONDS = 30;
const CHECK_EVERY = Duration.millis(250);
const ANSWER_WITHIN = Duration.seconds(1);
const APP_EXECUTABLE = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/;
/** What the app is started with, so it uses the same data and the same mail as this command. */
const PASSED_ON = ["HOME", "MAILDUST_MODE"];

function notRunning(detail: string, next: string): LocalAccessError {
  return new LocalAccessError({ code: "notRunning", detail, next });
}

/** The app this CLI came in: its launcher runs it on the app's own executable. */
function appBundle(): string | undefined {
  if (process.versions.electron === undefined) return undefined;
  return APP_EXECUTABLE.exec(process.execPath)?.[1];
}

const answers = Effect.fn("cli.answers")(
  function* (url: string) {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    yield* client.get(`${new URL(url).origin}/health`);
  },
  Effect.timeout(ANSWER_WITHIN),
  Effect.as(true),
  Effect.orElseSucceed(() => false),
  Effect.provide(FetchHttpClient.layer),
);

const answeringEndpoint = Effect.gen(function* () {
  const url = yield* endpointUrl;
  if (!(yield* answers(url))) {
    return yield* notRunning("Maildust did not answer.", "Try again in a moment.");
  }
  return url;
});

/**
 * Claims the start so a second command waits for it instead of starting the app again. A claim
 * older than a start can take was left by a command that stopped, and is taken over.
 */
const claimStart = Effect.fn("cli.claimStart")(function* (path: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const claim = fileSystem.writeFileString(path, "", { flag: "wx", mode: 0o600 }).pipe(
    Effect.as(true),
    Effect.catchTag("PlatformError", (error) =>
      Effect.succeed(error.reason._tag !== "AlreadyExists"),
    ),
  );
  yield* fileSystem
    .makeDirectory(path.slice(0, path.lastIndexOf("/")), { recursive: true })
    .pipe(Effect.ignore);
  if (yield* claim) return true;
  const made = yield* fileSystem.stat(path).pipe(
    Effect.map((info) => Option.getOrUndefined(info.mtime)),
    Effect.orElseSucceed(() => undefined),
  );
  const now = yield* Clock.currentTimeMillis;
  if (made !== undefined && now - made.getTime() < START_SECONDS * 1000) return false;
  const stale = `${path}.${process.pid}`;
  const tookOver = yield* fileSystem.rename(path, stale).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!tookOver) return false;
  yield* fileSystem.remove(stale).pipe(Effect.ignore);
  return yield* claim;
});

const openApp = Effect.fn("cli.openApp")(function* (bundle: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const passedOn: Array<string> = [];
  for (const name of PASSED_ON) {
    const value = yield* Config.option(Config.String(name));
    if (Option.isSome(value)) passedOn.push("--env", `${name}=${value.value}`);
  }
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(
        "/usr/bin/open",
        ["-n", "-g", "-a", bundle, ...passedOn, "--args", "--background"],
        { env: {}, extendEnv: false },
      ),
    )
    .pipe(Effect.orElseSucceed(() => -1));
  if (exitCode !== 0) {
    return yield* notRunning(
      `Maildust at ${bundle} could not be started.`,
      "Ask the owner to open Maildust, then try again.",
    );
  }
});

/** Whether a Maildust already holds the data folder: its single-instance lock names a live process. */
const appHoldsFolder = Effect.fn("cli.appHoldsFolder")(function* (home: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const lock = yield* fileSystem
    .readLink(`${home}/Library/Application Support/Maildust/SingletonLock`)
    .pipe(Effect.orElseSucceed(() => ""));
  const pid = Number(lock.slice(lock.lastIndexOf("-") + 1));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  return yield* Effect.sync(() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
});

/**
 * The running app's endpoint. When Maildust is closed or stopped answering, the app this CLI came
 * in is started in the background, with no window and without taking focus, and this waits for it.
 * A command started while another is starting it waits for that start instead.
 */
export const runningEndpoint = Effect.gen(function* () {
  if (Option.isSome(yield* Config.option(Config.String(URL_VARIABLE)))) return yield* endpointUrl;
  const answering = yield* answeringEndpoint.pipe(Effect.option);
  if (Option.isSome(answering)) return answering.value;
  const bundle = appBundle();
  if (bundle === undefined) {
    return yield* notRunning(
      "Maildust is not running.",
      "Ask the owner to open Maildust, then try again.",
    );
  }
  const fileSystem = yield* FileSystem.FileSystem;
  if (!(yield* fileSystem.exists(process.execPath).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* notRunning(
      `Maildust is no longer at ${bundle}, so it could not be started.`,
      "Ask the owner to open Maildust and install its command line tool again from the palette.",
    );
  }
  const home = yield* Config.String("HOME");
  if (yield* appHoldsFolder(home)) {
    const url = yield* answeringEndpoint.pipe(
      Effect.retry(Schedule.spaced(CHECK_EVERY)),
      Effect.timeoutOption(Duration.seconds(START_SECONDS)),
    );
    if (Option.isNone(url)) {
      return yield* notRunning(
        `Maildust is open but did not answer within ${START_SECONDS} seconds.`,
        "Ask the owner to check Maildust, then try again.",
      );
    }
    return url.value;
  }
  const claimPath = `${home}/.config/maildust/starting`;
  const starting = yield* claimStart(claimPath);
  const waited = Effect.gen(function* () {
    const opened =
      starting &&
      Option.isNone(yield* answeringEndpoint.pipe(Effect.option)) &&
      !(yield* appHoldsFolder(home));
    if (opened) yield* openApp(bundle);
    const url = yield* answeringEndpoint.pipe(
      Effect.retry(Schedule.spaced(CHECK_EVERY)),
      Effect.timeoutOption(Duration.seconds(START_SECONDS)),
    );
    if (opened && Option.isSome(url)) {
      yield* Console.error("Maildust was not running, so it was started in the background.");
    }
    return url;
  }).pipe(
    Effect.ensuring(starting ? fileSystem.remove(claimPath).pipe(Effect.ignore) : Effect.void),
  );
  const url = yield* waited;
  if (Option.isNone(url)) {
    return yield* notRunning(
      `Maildust was started but did not answer within ${START_SECONDS} seconds.`,
      "Ask the owner to open Maildust and check it, then try again.",
    );
  }
  return url.value;
});
