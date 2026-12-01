import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import type { ServerBootstrap } from "@mailbridge/contracts";

/** Which implementation backs a service: made-up data, or Apple Mail itself. */
export type AdapterKind = "fake" | "real";

/** How scripts reach Mail: really, recorded against the fake mailbox, or not at all. */
export type ScriptingBackend = "real" | "recording" | "readonly";

/**
 * The one switch most runs need: `live` reads and drives the real Mail, `readonly` reads the real
 * store and refuses every action and send, `fake` uses made-up data throughout.
 */
export type ServerMode = "live" | "readonly" | "fake";

export const LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4773;

export class ServerConfig extends Context.Service<
  ServerConfig,
  {
    readonly host: typeof LOOPBACK_HOST;
    readonly port: number;
    readonly token: Redacted.Redacted<string>;
    readonly adapters: {
      readonly store: AdapterKind;
      readonly controller: AdapterKind;
      readonly send: AdapterKind;
      readonly engine: AdapterKind;
    };
    readonly scripting: ScriptingBackend;
    /** How often the fake store receives a new message. Zero turns arrivals off. */
    readonly fakeArrivalInterval: Duration.Duration;
    /** Conversations the fake store's arrivals reply into in turn, instead of starting new ones. */
    readonly fakeArrivalConversations: ReadonlyArray<string>;
    /** How long before now a fake arrival is dated, as when Mail syncs old mail late. */
    readonly fakeArrivalAge: Duration.Duration;
  }
>()("@mailbridge/server/config/ServerConfig") {}

const adapterKind = (name: string, fallback: AdapterKind) =>
  Config.Literals(["fake", "real"], name).pipe(Config.withDefault(fallback));

const readConfig = Effect.fn("ServerConfig.read")(function* (
  bootstrap: ServerBootstrap | undefined,
) {
  const mode = yield* Config.Literals(["live", "readonly", "fake"], "MAILBRIDGE_MODE").pipe(
    Config.withDefault<ServerMode>("live"),
  );
  const defaultAdapter = yield* adapterKind(
    "MAILBRIDGE_ADAPTER",
    mode === "fake" ? "fake" : "real",
  );
  const configuredScripting = yield* Config.Literals(
    ["real", "recording", "readonly"],
    "MAILBRIDGE_SCRIPTING",
  ).pipe(Config.withDefault<ScriptingBackend>("real"));
  const scripting: ScriptingBackend = mode === "readonly" ? "readonly" : configuredScripting;
  const port =
    bootstrap?.port ??
    (yield* Config.Port("MAILBRIDGE_PORT").pipe(Config.withDefault(DEFAULT_PORT)));
  const token =
    bootstrap === undefined
      ? yield* Config.Redacted("MAILBRIDGE_TOKEN")
      : Redacted.make(bootstrap.token);
  const arrivalSeconds = yield* Config.Int("MAILBRIDGE_FAKE_ARRIVAL_SECONDS").pipe(
    Config.withDefault(30),
  );
  const arrivalConversation = yield* Config.String("MAILBRIDGE_FAKE_ARRIVAL_CONVERSATION").pipe(
    Config.withDefault(""),
  );
  const arrivalAgeMinutes = yield* Config.Int("MAILBRIDGE_FAKE_ARRIVAL_AGE_MINUTES").pipe(
    Config.withDefault(0),
  );
  return ServerConfig.of({
    host: LOOPBACK_HOST,
    port,
    token,
    adapters: {
      store: yield* adapterKind("MAILBRIDGE_STORE_ADAPTER", defaultAdapter),
      controller: yield* adapterKind("MAILBRIDGE_CONTROLLER_ADAPTER", defaultAdapter),
      send: yield* adapterKind("MAILBRIDGE_SEND_ADAPTER", defaultAdapter),
      engine: yield* adapterKind("MAILBRIDGE_ENGINE_ADAPTER", defaultAdapter),
    },
    scripting,
    fakeArrivalInterval: Duration.seconds(Math.max(0, arrivalSeconds)),
    fakeArrivalAge: Duration.minutes(Math.max(0, arrivalAgeMinutes)),
    fakeArrivalConversations: arrivalConversation
      .split(",")
      .map((conversationId) => conversationId.trim())
      .filter((conversationId) => conversationId !== ""),
  });
});

/** Reads the environment; a desktop bootstrap, when given, supplies the port and token. */
export const layer = (bootstrap: ServerBootstrap | undefined) =>
  Layer.effect(ServerConfig, readConfig(bootstrap));
