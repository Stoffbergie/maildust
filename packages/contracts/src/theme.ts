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
