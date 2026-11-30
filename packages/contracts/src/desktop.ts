import * as Schema from "effect/Schema";

import { NonEmptyString } from "./baseSchemas.ts";

/** What the desktop shell hands its server on file descriptor 3 at launch. */
export const ServerBootstrap = Schema.Struct({
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  token: NonEmptyString,
});
export type ServerBootstrap = typeof ServerBootstrap.Type;

export interface DesktopServerConnection {
  readonly socketUrl: string;
}

/** Exposed to the renderer as `window.mailbridgeDesktop` by the desktop preload. */
export interface DesktopBridge {
  readonly getServerConnection: () => DesktopServerConnection;
}
