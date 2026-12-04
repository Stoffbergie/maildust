import type {
  PublishThemeInput,
  SelectThemeInput,
  SetThemeModeInput,
  ThemeRefusedError,
  ThemeState,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import type * as Option from "effect/Option";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export interface ThemeBackground {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

/**
 * The themes the app can be painted in, built in and from the themes folder, and the one current
 * choice. The choice is kept on disk by
 * the server, so every window, and anything that sets it from outside the app, sees the same one.
 */
export class Themes extends Context.Service<
  Themes,
  {
    readonly state: Effect.Effect<ThemeState>;
    /** The current state, then each change. */
    readonly changes: Stream.Stream<ThemeState>;
    readonly select: (input: SelectThemeInput) => Effect.Effect<ThemeState, ThemeRefusedError>;
    readonly setAppearance: (
      input: SetThemeModeInput,
    ) => Effect.Effect<ThemeState, ThemeRefusedError>;
    readonly publish: (input: PublishThemeInput) => Effect.Effect<ThemeState, ThemeRefusedError>;
    /** The image beside a theme file, `<id>.webp`, `.png`, `.jpg` or `.jpeg`, when there is one. */
    readonly background: (themeId: string) => Effect.Effect<Option.Option<ThemeBackground>>;
  }
>()("@maildust/server/themes/Themes") {}
