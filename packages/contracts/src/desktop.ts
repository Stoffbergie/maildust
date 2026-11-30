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

/** The System Settings panes Mailbridge points people to. */
export type DesktopSettingsPane = "fullDiskAccess" | "automation";

/** How an attachment leaves the app: in its default app, or in Quick Look. */
export type DesktopAttachmentMode = "open" | "quickLook";

export interface DesktopAttachmentFile {
  readonly fileName: string;
  readonly data: Uint8Array;
}

/** Exposed to the renderer as `window.mailbridgeDesktop` by the desktop preload. */
export interface DesktopBridge {
  /** Null for anything but the app's own page. */
  readonly getServerConnection: () => DesktopServerConnection | null;
  /** Opens an http, https or mailto link in the default app. Anything else is refused. */
  readonly openExternal: (url: string) => Promise<boolean>;
  /** Writes the file to a private temporary folder and opens it, or previews it with Quick Look. */
  readonly openAttachment: (
    file: DesktopAttachmentFile,
    mode: DesktopAttachmentMode,
  ) => Promise<boolean>;
  readonly openSystemSettings: (pane: DesktopSettingsPane) => Promise<boolean>;
  /** Quits and reopens the app, for permissions macOS only applies to a fresh process. */
  readonly relaunch: () => void;
}
