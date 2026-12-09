import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import type { LocalEndpointOwner, ServerBootstrap } from "@maildust/contracts";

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

/** Resolves whether the store adapter uses fake sample data or real Apple Mail, matching ServerConfig. */
export function resolveStoreAdapter(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AdapterKind {
  if (env.MAILDUST_STORE_ADAPTER === "fake" || env.MAILDUST_STORE_ADAPTER === "real") {
    return env.MAILDUST_STORE_ADAPTER;
  }
  if (env.MAILDUST_ADAPTER === "fake" || env.MAILDUST_ADAPTER === "real") {
    return env.MAILDUST_ADAPTER;
  }
  return env.MAILDUST_MODE === "fake" ? "fake" : "real";
}

export class ServerConfig extends Context.Service<
  ServerConfig,
  {
    readonly host: typeof LOOPBACK_HOST;
    readonly port: number;
    readonly token: Redacted.Redacted<string>;
    readonly owner: LocalEndpointOwner;
    readonly idleExitSeconds: number;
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
>()("@maildust/server/config/ServerConfig") {}

const adapterKind = (name: string, fallback: AdapterKind) =>
  Config.Literals(["fake", "real"], name).pipe(Config.withDefault(fallback));

export interface ServerRuntimeOptions {
  readonly port?: number;
  readonly token?: string;
  readonly owner?: LocalEndpointOwner;
  readonly idleExitSeconds?: number;
}

const readConfig = Effect.fn("ServerConfig.read")(function* (
  bootstrap: ServerBootstrap | undefined,
  options?: ServerRuntimeOptions,
) {
  const mode = yield* Config.Literals(["live", "readonly", "fake"], "MAILDUST_MODE").pipe(
    Config.withDefault<ServerMode>("live"),
  );
  const defaultAdapter = yield* adapterKind("MAILDUST_ADAPTER", mode === "fake" ? "fake" : "real");
  const configuredScripting = yield* Config.Literals(
    ["real", "recording", "readonly"],
    "MAILDUST_SCRIPTING",
  ).pipe(Config.withDefault<ScriptingBackend>("real"));
  const scripting: ScriptingBackend = mode === "readonly" ? "readonly" : configuredScripting;
  const port =
    bootstrap?.port ??
    options?.port ??
    (yield* Config.Port("MAILDUST_PORT").pipe(Config.withDefault(DEFAULT_PORT)));
  let token: Redacted.Redacted<string>;
  if (bootstrap !== undefined) {
    token = Redacted.make(bootstrap.token);
  } else if (options?.token !== undefined) {
    token = Redacted.make(options.token);
  } else {
    token = yield* Config.Redacted("MAILDUST_TOKEN");
  }
  const owner =
    options?.owner ??
    (yield* Config.Literals(["app", "helper"], "MAILDUST_OWNER").pipe(
      Config.withDefault<LocalEndpointOwner>("app"),
    ));
  const configuredIdleExit = yield* Config.Int("MAILDUST_IDLE_EXIT_SECONDS").pipe(
    Config.withDefault(0),
  );
  const idleExitSeconds = Math.max(0, options?.idleExitSeconds ?? configuredIdleExit);
  const arrivalSeconds = yield* Config.Int("MAILDUST_FAKE_ARRIVAL_SECONDS").pipe(
    Config.withDefault(30),
  );
  const arrivalConversation = yield* Config.String("MAILDUST_FAKE_ARRIVAL_CONVERSATION").pipe(
    Config.withDefault(""),
  );
  const arrivalAgeMinutes = yield* Config.Int("MAILDUST_FAKE_ARRIVAL_AGE_MINUTES").pipe(
    Config.withDefault(0),
  );
  return ServerConfig.of({
    host: LOOPBACK_HOST,
    port,
    token,
    owner,
    idleExitSeconds,
    adapters: {
      store: yield* adapterKind("MAILDUST_STORE_ADAPTER", defaultAdapter),
      controller: yield* adapterKind("MAILDUST_CONTROLLER_ADAPTER", defaultAdapter),
      send: yield* adapterKind("MAILDUST_SEND_ADAPTER", defaultAdapter),
      engine: yield* adapterKind("MAILDUST_ENGINE_ADAPTER", defaultAdapter),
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

/** Reads the environment; a desktop bootstrap or CLI runtime options can supply the port, token, owner and idle timeout. */
export const layer = (bootstrap: ServerBootstrap | undefined, options?: ServerRuntimeOptions) =>
  Layer.effect(ServerConfig, readConfig(bootstrap, options));
