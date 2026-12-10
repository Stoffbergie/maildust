import * as Schema from "effect/Schema";

import type { AccountId, AttachmentId, ConversationId } from "./baseSchemas.ts";
import { NonEmptyString } from "./baseSchemas.ts";
import type { MessageRef } from "./mail.ts";
import type { NotificationAllowance } from "./notifications.ts";
import type { UnsubscribePageResult } from "./unsubscribe.ts";

/** What the desktop shell hands its server on file descriptor 3 at launch. */
export const ServerBootstrap = Schema.Struct({
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  token: NonEmptyString,
});
export type ServerBootstrap = typeof ServerBootstrap.Type;

export interface DesktopServerConnection {
  readonly socketUrl: string;
}

/** The System Settings panes Maildust points people to. */
export type DesktopSettingsPane = "fullDiskAccess" | "automation" | "mailNotifications";

/** How an attachment leaves the app: in its default app, or in Quick Look. */
export type DesktopAttachmentMode = "open" | "quickLook";

/** What the desktop shell needs to finish an unsubscribe page out of sight. */
export interface DesktopUnsubscribePageRequest {
  readonly url: string;
  /** The address the newsletter was sent to: the only thing ever typed into the page. */
  readonly address: string;
}

/** An attachment to open, drag or save, named by its message and id. */
export interface DesktopAttachmentToSave {
  readonly message: MessageRef;
  readonly attachmentId: AttachmentId;
}

/** A `mailto:` link opened anywhere on the Mac, read into the fields of a new message. */
export interface DesktopComposeLink {
  /** Each entry is one address as written in the link, such as `Ann <ann@example.com>`. */
  readonly to: ReadonlyArray<string>;
  readonly cc: ReadonlyArray<string>;
  readonly bcc: ReadonlyArray<string>;
  readonly subject: string;
  /** Plain text with `\n` line breaks, for the composer to place as it sees fit. */
  readonly body: string;
}

/** Whether mail links on this Mac open Maildust. */
export interface DesktopMailLinkHandler {
  readonly isDefault: boolean;
  /** The app that opens mail links now, such as "Mail", when macOS reports one. */
  readonly currentAppName: string | null;
  /** False in development builds, where becoming the default would claim links for Electron. */
  readonly canChange: boolean;
}

/**
 * What a message link points at. The account and the message's key (its RFC Message-ID) identify
 * it; the ref's id and mailbox say where it was when the link was made. Pass the ref to the server
 * as it is: a stale id falls back to the key within the same account.
 */
export interface DesktopMessageLinkTarget {
  readonly accountId: AccountId;
  readonly message: MessageRef;
}

/** A file from the Mac, read and ready to attach. */
export interface DesktopLocalFile {
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly data: Uint8Array;
}

/** A file asked for by the user: read, too large to attach, or not there. */
export type DesktopLocalFileResult =
  | { readonly _tag: "file"; readonly file: DesktopLocalFile }
  | {
      readonly _tag: "tooLarge";
      readonly fileName: string;
      readonly size: number;
      readonly limit: number;
    }
  | { readonly _tag: "notFound" };

/** Files dropped on the Dock icon or opened with Maildust, to start a new message with. */
export type DesktopOpenedFile = Exclude<DesktopLocalFileResult, { readonly _tag: "notFound" }>;

export interface DesktopLaunchAtLogin {
  readonly enabled: boolean;
  /** macOS asks the user to approve the login item in System Settings first. */
  readonly needsApproval: boolean;
  /** False in development builds, where the login item would start Electron itself. */
  readonly canChange: boolean;
}

/** Whether Maildust may post new-mail notifications, and whether Apple Mail still posts its own. */
export interface DesktopNotificationSetup {
  readonly permission: NotificationAllowance;
  /** `unknown` when macOS's notification settings could not be read. */
  readonly mail: NotificationAllowance;
}

/** Stops a listener added with one of the bridge's `on...` calls. */
export type DesktopUnsubscribe = () => void;

/** Whether the main desktop window currently has focus, is hidden/minimised, or is full-screen. */
export interface DesktopWindowActivity {
  readonly focused: boolean;
  readonly hidden: boolean;
  readonly fullScreen: boolean;
}

/** Lifecycle of the in-app desktop updater. */
export type DesktopUpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "upToDate"
  | "error";

/** Current auto-update state exposed from the desktop shell to the renderer. */
export interface DesktopUpdateState {
  readonly status: DesktopUpdateStatus;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly downloadedVersion: string | null;
  readonly progressPercent: number | null;
  readonly message: string | null;
}

/** Exposed to the renderer as `window.maildustDesktop` by the desktop preload. */
/** The `maildust` command line tool that ships inside the app. */
export interface DesktopCommandLineTool {
  /** Its absolute path inside the app, for MCP client configs; null in development builds. */
  readonly path: string | null;
  /** Where it is linked onto PATH, or null while it is not. */
  readonly linkedAt: string | null;
  /** Why it could not be linked, in one sentence, or null. */
  readonly problem: string | null;
}

export interface DesktopBridge {
  /** Null for anything but the app's own page. */
  readonly getServerConnection: () => DesktopServerConnection | null;
  /** Opens an http, https or mailto link in the default app. Anything else is refused. */
  readonly openExternal: (url: string) => Promise<boolean>;
  /** Streams the attachment from the local server to a private temporary folder and opens or Quick Looks it. */
  readonly openAttachment: (
    file: DesktopAttachmentToSave & { readonly fileName?: string },
    mode: DesktopAttachmentMode,
  ) => Promise<boolean>;
  readonly openSystemSettings: (pane: DesktopSettingsPane) => Promise<boolean>;
  /** Quits and reopens the app, for permissions macOS only applies to a fresh process. */
  readonly relaunch: () => void;

  /**
   * Mail links opened anywhere on the Mac while Maildust is the default mail app, including the
   * one that launched it. Links that arrive before the first listener are held for it.
   */
  readonly onComposeLink: (listener: (link: DesktopComposeLink) => void) => DesktopUnsubscribe;
  readonly getMailLinkHandler: () => Promise<DesktopMailLinkHandler>;
  /** Makes Maildust open mail links. Only on the user's say-so; never call it unprompted. */
  readonly makeDefaultMailLinkHandler: () => Promise<DesktopMailLinkHandler>;

  /** Reads what the app saved under a key on an earlier run, or null. Synchronous for first paint. */
  readonly readUiState: (key: string) => unknown;
  /** Saves a JSON value under a key for the next run; null removes it. Keys: 1–64 of `A-Za-z0-9._:-`. */
  readonly writeUiState: (key: string, value: unknown) => void;

  readonly getLaunchAtLogin: () => Promise<DesktopLaunchAtLogin>;
  readonly setLaunchAtLogin: (enabled: boolean) => Promise<DesktopLaunchAtLogin>;

  readonly getCommandLineTool: () => Promise<DesktopCommandLineTool>;
  /** Links the tool into ~/.local/bin, without sudo. Only on the user's say-so. */
  readonly linkCommandLineTool: () => Promise<DesktopCommandLineTool>;

  /** Builds a `maildust-link://message?...` link that reopens the message in Maildust. Null when the target cannot make one. */
  readonly createMessageLink: (target: DesktopMessageLinkTarget) => string | null;
  /**
   * Puts the message link on the clipboard, titled with `title` where the paste target shows one.
   * Returns the link, or null when the target does not make a valid one.
   */
  readonly copyMessageLink: (
    target: DesktopMessageLinkTarget,
    title: string,
  ) => Promise<string | null>;
  /** Message links clicked anywhere on the Mac. Links that arrive before the first listener are held. */
  readonly onMessageLink: (
    listener: (target: DesktopMessageLinkTarget) => void,
  ) => DesktopUnsubscribe;

  /** The newest screenshot, from wherever macOS saves them. */
  readonly getLatestScreenshot: () => Promise<DesktopLocalFileResult>;
  /** The newest finished download in Downloads. */
  readonly getLatestDownload: () => Promise<DesktopLocalFileResult>;

  /**
   * Starts a native file drag of an attachment, for Finder or another app. Call it from
   * `dragstart` after `preventDefault()`. False when the attachment could not be fetched.
   */
  readonly startAttachmentDrag: (
    message: MessageRef,
    attachmentId: AttachmentId,
  ) => Promise<boolean>;

  /**
   * Saves attachments to Downloads under their own names, never overwriting a file. Answers with
   * each file's saved path in order, or null for one that could not be saved.
   */
  readonly saveAttachments: (
    files: ReadonlyArray<DesktopAttachmentToSave>,
  ) => Promise<ReadonlyArray<string | null>>;
  /** Shows a file saved by `saveAttachments` in this run in Finder. */
  readonly showSavedAttachment: (path: string) => Promise<boolean>;

  /** Files dropped on the Dock icon or opened with Maildust from Finder, one event per drop. */
  readonly onOpenFiles: (
    listener: (files: ReadonlyArray<DesktopOpenedFile>) => void,
  ) => DesktopUnsubscribe;
  /**
   * Loads an unsubscribe page out of sight in a throwaway session and finishes it. On `needsYou`
   * the page stays loaded for a few minutes under its `pageId`, ready to show.
   */
  readonly runUnsubscribePage: (
    request: DesktopUnsubscribePageRequest,
  ) => Promise<UnsubscribePageResult>;
  /** Shows a page kept after `needsYou` so the user can finish it. False once it has expired. */
  readonly showUnsubscribePage: (pageId: string) => Promise<boolean>;
  /** Closes a kept page. */
  readonly closeUnsubscribePage: (pageId: string) => void;

  readonly getNotificationSetup: () => Promise<DesktopNotificationSetup>;
  /**
   * Lets Maildust post new-mail notifications. The first time, macOS asks the user. Only on the
   * user's say-so; never call it unprompted.
   */
  readonly allowNotifications: () => Promise<DesktopNotificationSetup>;
  /** Says which conversation is open, so new mail in it does not notify while it is in front. */
  readonly reportOpenConversation: (conversationId: ConversationId | null) => void;
  /** A notification for several new emails was clicked. Clicks before the first listener are held. */
  readonly onOpenInbox: (listener: () => void) => DesktopUnsubscribe;
  /** Emits when the main desktop window gains/loses focus or is hidden/shown. */
  readonly onWindowActivity: (
    listener: (activity: DesktopWindowActivity) => void,
  ) => DesktopUnsubscribe;
  /** Tells the desktop shell when transient UI work (compose, in-flight send/action, prompt) must keep a hidden window alive. */
  readonly reportKeepWindowAlive: (keepAlive: boolean) => void;
  /** Reads the current desktop auto-update state. */
  readonly getAppUpdateState: () => Promise<DesktopUpdateState>;
  /** Emits whenever the desktop auto-update state changes. */
  readonly onAppUpdateState: (listener: (state: DesktopUpdateState) => void) => DesktopUnsubscribe;
  /** Checks GitHub Releases for a newer signed Maildust release. */
  readonly checkForAppUpdates: () => Promise<DesktopUpdateState>;
  /** Quits and installs a downloaded update, then relaunches Maildust. */
  readonly installAppUpdate: () => Promise<boolean>;
}
