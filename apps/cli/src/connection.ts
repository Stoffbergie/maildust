import { LocalAccessError, LocalEndpoint } from "@maildust/contracts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The variable that carries a connection's token. Tokens never go on the command line. */
export const TOKEN_VARIABLE = "MAILDUST_ACCESS_TOKEN";
/** Points the CLI at a server other than the running app's, such as a development one. */
export const URL_VARIABLE = "MAILDUST_URL";

const OTHERS_MAY_READ = 0o077;

const decodeEndpoint = Schema.decodeUnknownEffect(Schema.fromJsonString(LocalEndpoint));

/** Where the token file lives: readable by its owner alone. */
export const tokenFilePath = Effect.gen(function* () {
  const home = yield* Config.String("HOME");
  return `${home}/.config/maildust/token`;
});

function isLocalHttpUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
}

const notRunning = new LocalAccessError({
  code: "notRunning",
  detail: "Maildust is not running.",
  next: "Ask the owner to open Maildust, then try again.",
});

/** The running app's local endpoint, from the file it publishes while it runs. */
export const endpointUrl = Effect.gen(function* () {
  const override = yield* Config.option(Config.String(URL_VARIABLE));
  if (Option.isSome(override)) return override.value;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const mode = yield* Config.option(Config.String("MAILDUST_MODE"));
  const fileName = Option.contains(mode, "fake")
    ? "local-endpoint-sample.json"
    : "local-endpoint.json";
  const path = `${home}/Library/Application Support/Maildust/${fileName}`;
  const unreadable = new LocalAccessError({
    code: "failed",
    detail: `${path} could not be read.`,
    next: "Ask the owner to restart Maildust, which writes it again.",
  });
  const text = yield* fileSystem
    .readFileString(path)
    .pipe(Effect.mapError((error) => (error.reason._tag === "NotFound" ? notRunning : unreadable)));
  const endpoint = yield* decodeEndpoint(text).pipe(Effect.mapError(() => unreadable));
  if (!isLocalHttpUrl(endpoint.url)) return yield* unreadable;
  return endpoint.url;
});

/** The connection's token, from the environment or the owner-only token file. */
export const accessToken = Effect.gen(function* () {
  const fromEnvironment = yield* Config.option(Config.String(TOKEN_VARIABLE));
  if (Option.isSome(fromEnvironment) && fromEnvironment.value.trim() !== "") {
    return fromEnvironment.value.trim();
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* tokenFilePath;
  const info = yield* fileSystem.stat(path).pipe(Effect.option);
  if (Option.isNone(info)) {
    return yield* new LocalAccessError({
      code: "unauthorized",
      detail: "No token was given.",
      next: `Set ${TOKEN_VARIABLE}, or put the token in ${path}, readable by you alone.`,
    });
  }
  if ((info.value.mode & OTHERS_MAY_READ) !== 0) {
    return yield* new LocalAccessError({
      code: "unauthorized",
      detail: `Others can read or change ${path}, so it was not used.`,
      next: `Run chmod 600 ${path}, then try again.`,
    });
  }
  const token = yield* fileSystem.readFileString(path).pipe(
    Effect.mapError(
      () =>
        new LocalAccessError({
          code: "unauthorized",
          detail: `${path} could not be read.`,
          next: "Check the file, then try again.",
        }),
    ),
  );
  return token.trim();
});
