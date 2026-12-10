import * as Schema from "effect/Schema";

export const ThemeAppearance = Schema.Literals(["light", "dark"]);
export type ThemeAppearance = typeof ThemeAppearance.Type;

export const ThemeSeedColor = Schema.String.check(
  Schema.isPattern(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/),
);

const ThemeColors = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/)),
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
);

export const THEME_CSS_MAX_LENGTH = 100_000;

/**
 * A theme file in T3 Code's format, so a T3 Code theme works as it is. `canvas` and `accent`
 * derive every colour; `colors` sets single roles by T3 Code's role names, and `variants` does the
 * same for the other appearance. Roles Maildust has no use for are accepted and ignored.
 */
export const ThemeFile = Schema.Struct({
  version: Schema.optional(Schema.Literal(1)),
  name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(48)),
  appearance: ThemeAppearance,
  canvas: Schema.optional(ThemeSeedColor),
  accent: Schema.optional(ThemeSeedColor),
  colors: Schema.optional(ThemeColors),
  variants: Schema.optional(
    Schema.Struct({
      light: Schema.optional(ThemeColors),
      dark: Schema.optional(ThemeColors),
    }),
  ),
  css: Schema.optional(Schema.String.check(Schema.isMaxLength(THEME_CSS_MAX_LENGTH))),
});
export type ThemeFile = typeof ThemeFile.Type;

/** A theme's id: a built-in's, such as `maildust`, or a theme file's name without `.json`. */
export const ThemeId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/));
export type ThemeId = typeof ThemeId.Type;

/** Whether the app follows the system's light or dark, or stays in one. */
export const ThemeMode = Schema.Literals(["system", "light", "dark"]);
export type ThemeMode = typeof ThemeMode.Type;

/**
 * The one current choice, kept by the server so every window and every way of setting it agree:
 * the appearance, and the theme paired with each of light and dark.
 */
export const ThemeChoice = Schema.Struct({
  appearance: ThemeMode,
  light: ThemeId,
  dark: ThemeId,
});
export type ThemeChoice = typeof ThemeChoice.Type;

export const ThemeSource = Schema.Literals(["builtIn", "folder"]);
export type ThemeSource = typeof ThemeSource.Type;

/** A theme the app can be painted in, with the file it is painted from. */
export const ThemeEntry = Schema.Struct({
  id: ThemeId,
  source: ThemeSource,
  file: ThemeFile,
  /** Changes whenever the background image beside a theme file does; absent without one. */
  background: Schema.optional(Schema.String),
});
export type ThemeEntry = typeof ThemeEntry.Type;

/** How many theme files the themes folder holds; more are ignored and publishing is refused. */
export const MAX_THEME_FILES = 32;

/** A theme's background image: its largest size, and the types it can be, by file extension. */
export const MAX_THEME_BACKGROUND_BYTES = 16 * 1024 * 1024;
export const THEME_BACKGROUND_TYPES = [
  { extension: "webp", contentType: "image/webp" },
  { extension: "png", contentType: "image/png" },
  { extension: "jpg", contentType: "image/jpeg" },
  { extension: "jpeg", contentType: "image/jpeg" },
] as const;

/** The CSS variable theme CSS reads a theme's background image from, as a url(). */
export const THEME_BACKGROUND_VARIABLE = "--theme-background-image";

/** The route a theme's background image is served on, behind the launch token. */
export const THEME_BACKGROUND_PATH = "/theme-background";
export const THEME_BACKGROUND_THEME_PARAM = "theme";
export const THEME_BACKGROUND_REVISION_PARAM = "v";

/** Every theme, built in first, then the themes folder's, and the current choice. */
export const ThemeState = Schema.Struct({
  choice: ThemeChoice,
  themes: Schema.Array(ThemeEntry),
});
export type ThemeState = typeof ThemeState.Type;

/**
 * Makes a theme current. With `appearance`, only for light or dark; without it, for every
 * appearance the theme has, and a theme with only one appearance also switches the app to it
 * while the app is held in the other.
 */
export const SelectThemeInput = Schema.Struct({
  themeId: Schema.String,
  appearance: Schema.optional(ThemeAppearance),
});
export type SelectThemeInput = typeof SelectThemeInput.Type;

/**
 * Writes a theme into the themes folder as `<themeId>.json`, checked as a file dropped there is,
 * replacing one of the same id. It is not made current. `file` is a theme file's JSON value; one
 * that is not in T3 Code's format is refused with the reason.
 */
export const PublishThemeInput = Schema.Struct({
  themeId: Schema.String,
  file: Schema.Unknown,
});
export type PublishThemeInput = typeof PublishThemeInput.Type;

export const SetThemeModeInput = Schema.Struct({ appearance: ThemeMode });
export type SetThemeModeInput = typeof SetThemeModeInput.Type;

/** A theme was not made current or not published; `reason` is a sentence saying why. */
export class ThemeRefusedError extends Schema.TaggedError<ThemeRefusedError>()(
  "ThemeRefusedError",
  {
    themeId: Schema.optional(Schema.String),
    reason: Schema.String,
    missing: Schema.optionalKey(Schema.Literal(true)),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
