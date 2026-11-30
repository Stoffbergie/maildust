import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import type { ServerBootstrap } from "@mailbridge/contracts";

/** Which implementation backs a service: made-up data, or Apple Mail itself. */
export type AdapterKind = "fake" | "real";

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
    /** How often the fake store receives a new message. Zero turns arrivals off. */
    readonly fakeArrivalInterval: Duration.Duration;
  }
>()("@mailbridge/server/config/ServerConfig") {}

const adapterKind = (name: string, fallback: AdapterKind) =>
  Config.Literals(["fake", "real"], name).pipe(Config.withDefault(fallback));

const readConfig = Effect.fn("ServerConfig.read")(function* (
  bootstrap: ServerBootstrap | undefined,
) {
  const defaultAdapter = yield* adapterKind("MAILBRIDGE_ADAPTER", "fake");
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
    fakeArrivalInterval: Duration.seconds(Math.max(0, arrivalSeconds)),
  });
});

/** Reads the environment; a desktop bootstrap, when given, supplies the port and token. */
export const layer = (bootstrap: ServerBootstrap | undefined) =>
  Layer.effect(ServerConfig, readConfig(bootstrap));
