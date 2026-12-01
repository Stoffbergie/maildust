import * as Schema from "effect/Schema";

import { NonEmptyString } from "./baseSchemas.ts";

/**
 * Whether macOS lets an app post notifications, from the system's own notification settings.
 * `notAsked` means the app never asked; `unknown` means the settings could not be read.
 */
export const NotificationAllowance = Schema.Literals(["allowed", "denied", "notAsked", "unknown"]);
export type NotificationAllowance = typeof NotificationAllowance.Type;

export const NotificationSettingsInput = Schema.Struct({
  /** The bundle identifier of the app asking, which macOS files its notification setting under. */
  appBundleId: NonEmptyString,
});
export type NotificationSettingsInput = typeof NotificationSettingsInput.Type;

/** Whether the asking app may notify, and whether Apple Mail still does. Read-only. */
export const NotificationSettings = Schema.Struct({
  app: NotificationAllowance,
  mail: NotificationAllowance,
});
export type NotificationSettings = typeof NotificationSettings.Type;
