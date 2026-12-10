import {
  formatSchemaDetail,
  LocalAccessError,
  MAX_THEME_BACKGROUND_BYTES,
  MAX_THEME_FILES,
  THEME_BACKGROUND_TYPES,
  THEME_BACKGROUND_VARIABLE,
  THEME_CSS_MAX_LENGTH,
  type LocalTheme,
  type LocalThemeInput,
  type LocalThemeResult,
  type LocalThemes,
  type ThemeRefusedError,
  type ThemeState,
} from "@maildust/contracts";
import { DEFAULT_THEME_ID } from "@maildust/shared/builtInThemes";
import { THEME_HOOKS } from "@maildust/shared/themeHooks";
import { READABLE, ROLE_TOKENS, themeAppearances } from "@maildust/shared/themePalette";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { Themes } from "../themes/Themes.ts";
import { invalid } from "./localScope.ts";

const MEGABYTE = 1024 * 1024;
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const LARGEST_THEME_FILE = MEGABYTE;

function themeGuide(): string {
  const roles = Object.entries(ROLE_TOKENS)
    .map(([role, token]) => `- \`${role}\`: Maildust's \`--${token}\``)
    .join("\n");
  const hooks = THEME_HOOKS.map((hook) => `- \`${hook.selector}\`: ${hook.what}`).join("\n");
  const imageTypes = THEME_BACKGROUND_TYPES.map((type) => type.extension).join(", ");
  return `# Restyling Maildust

A theme is a JSON file in T3 Code's format, so a T3 Code theme works as it is. Maildust draws every colour from it and keeps text readable whatever it says.

## The short form

\`\`\`json
{ "name": "Solarized", "appearance": "dark", "canvas": "#002b36", "accent": "#268bd2" }
\`\`\`

- \`appearance\` is the one the top-level colours are for. A theme has only that one unless \`variants\` gives the other, such as \`"variants": { "light": { "canvas": "#fdf6e3", "accent": "#268bd2" } }\`; \`"light": {}\` reuses the derived colours.
- \`canvas\` is the ground everything sits on and \`accent\` colours icons and highlights, both as hex such as \`#002b36\`. Every other colour is derived from them.
- \`name\` is up to 48 characters.

## Colour roles

\`colors\` (and each variant) can set single roles by T3 Code's names, as any CSS colour: hex, rgb(), hsl() or oklch(). Maildust uses these; others are accepted and ignored:

${roles}

## Contrast

Every text colour keeps at least ${READABLE}:1 against each fill it can sit on. A colour that would not is moved just far enough, so text may come out lighter or darker than written.

## Custom CSS

\`css\` holds up to ${THEME_CSS_MAX_LENGTH.toLocaleString("en-US")} characters of CSS, applied over the app. These hooks stay stable:

${hooks}

A background image published with \`theme background\` is in the CSS variable \`${THEME_BACKGROUND_VARIABLE}\` as a url(), for example \`[data-panes] { background: var(${THEME_BACKGROUND_VARIABLE}) center / cover; }\`.

CSS may not load anything: no @import, image-set() or src(), no url() other than data: or #id, and no backslash escapes outside strings. A theme with any of these is refused with the reason.

## Limits

- Theme ids are lower-case letters, digits and dashes, up to 48, and cannot be a built-in's.
- The themes folder holds at most ${MAX_THEME_FILES} theme files.
- A background image is ${imageTypes}, at most ${MAX_THEME_BACKGROUND_BYTES / MEGABYTE} MB.

## Steps

1. \`theme list\` shows every theme and the current choice; \`theme get\` returns one theme's file to start from.
2. \`theme publish\` checks and saves your file under an id. A refusal says what to fix.
3. \`theme background\` adds or removes a background image.
4. \`theme choose\` uses it in every window at once, for light, dark or both, and \`mode\` sets whether the app follows the system. Choosing \`${DEFAULT_THEME_ID}\` always works and undoes everything.
5. \`theme remove\` deletes a theme you published.
`;
}

function summaryOf(state: ThemeState): LocalThemes {
  return {
    mode: state.choice.appearance,
    light: state.choice.light,
    dark: state.choice.dark,
    themes: state.themes.map((theme) => ({
      id: theme.id,
      name: theme.file.name,
      source: theme.source,
      appearances: themeAppearances(theme.file),
      ...(theme.background === undefined ? {} : { background: true as const }),
    })),
  };
}

function refused(error: ThemeRefusedError, next: string): LocalAccessError {
  const missing = error.missing === true;
  return new LocalAccessError({
    code: missing ? "notFound" : "invalid",
    detail: formatSchemaDetail(error.reason),
    next: missing ? "Run theme list to see every theme's id." : next,
  });
}

/** Restyles the app through the same themes the owner picks from; nothing here reaches mail. */
export const makeLocalAppearance = Effect.gen(function* () {
  const themes = yield* Themes;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const readFile = Effect.fn("LocalAccess.readThemeFile")(function* (
    filePath: string,
    largest: number,
  ) {
    if (!path.isAbsolute(filePath)) {
      return yield* invalid(`The path ${filePath} is not absolute.`, "Give the file's full path.");
    }
    const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
    if (info._tag === "None" || info.value.type !== "File") {
      return yield* invalid(`There is no file at ${filePath}.`, "Check the path names a file.");
    }
    if (Number(info.value.size) > largest) {
      return yield* invalid(
        `The file at ${filePath} is larger than ${Math.round(largest / MEGABYTE)} MB.`,
        "Use a smaller file.",
      );
    }
    return yield* fileSystem
      .readFile(filePath)
      .pipe(
        Effect.catch(() =>
          invalid(`The file at ${filePath} could not be read.`, "Check it can be opened."),
        ),
      );
  });

  const current = themes.state.pipe(Effect.map(summaryOf));

  const requireThemeId = (themeId: string | undefined, action: string) =>
    themeId === undefined
      ? invalid(
          `theme ${action} needs a theme id.`,
          action === "publish"
            ? "Pass theme with a new theme id (lower-case letters, digits and dashes)."
            : "Run theme list to see every theme's id.",
        )
      : Effect.succeed(themeId);

  const getTheme = Effect.fn("LocalAccess.theme.get")(function* (themeId: string) {
    const state = yield* themes.state;
    const found = state.themes.find((candidate) => candidate.id === themeId);
    if (found === undefined) {
      return yield* new LocalAccessError({
        code: "notFound",
        detail: `There is no theme "${themeId}".`,
        next: "Run theme list to see every theme's id.",
      });
    }
    const result: LocalTheme = {
      id: found.id,
      source: found.source,
      file: found.file,
      ...(found.background === undefined ? {} : { background: true as const }),
    };
    return result;
  });

  const publish = Effect.fn("LocalAccess.theme.publish")(function* (
    themeId: string,
    input: LocalThemeInput,
  ) {
    if ((input.file === undefined) === (input.path === undefined)) {
      return yield* invalid(
        "Give the theme file as file or as path, one of them.",
        "Pass the JSON text in file, or the file's absolute path in path.",
      );
    }
    let text = input.file ?? "";
    if (input.path !== undefined) {
      text = new TextDecoder().decode(yield* readFile(input.path, LARGEST_THEME_FILE));
    }
    const trimmed = text.trim();
    const looksLikePath =
      input.path === undefined &&
      !trimmed.includes("\n") &&
      (/^(?:\/|~\/|\.\.?\/)/.test(trimmed) || trimmed.endsWith(".json"));
    const parsed = yield* decodeJson(text).pipe(
      Effect.mapError(
        () =>
          new LocalAccessError({
            code: "invalid",
            detail: "The theme file is not JSON.",
            next: looksLikePath
              ? "If you passed a file path, pass it via path instead of file; otherwise fix the JSON and publish again; theme guide shows the format."
              : "Fix the JSON and publish again; theme guide shows the format.",
          }),
      ),
    );
    const fromPath = input.path;
    const state = yield* themes.publish({ themeId, file: parsed }).pipe(
      Effect.mapError((error) => {
        if (fromPath === undefined) {
          return refused(
            error,
            "Fix the issue above and publish again; theme guide shows the format.",
          );
        }
        return new LocalAccessError({
          code: "invalid",
          detail: `The file at ${fromPath} is not a theme Maildust can use.`,
          next: "Pass the JSON inline instead of by path to see the exact validation reason (paths never echo file contents); theme guide shows the format.",
        });
      }),
    );
    return summaryOf(state);
  });

  const background = Effect.fn("LocalAccess.theme.background")(function* (
    themeId: string,
    imagePath: string | undefined,
  ) {
    if (imagePath === undefined) {
      const state = yield* themes
        .setBackground({ themeId })
        .pipe(
          Effect.mapError((error) => refused(error, "Run theme list to see published themes.")),
        );
      return summaryOf(state);
    }
    const extension = path.extname(imagePath).slice(1).toLowerCase();
    const bytes = yield* readFile(imagePath, MAX_THEME_BACKGROUND_BYTES);
    const state = yield* themes
      .setBackground({ themeId, image: { bytes, extension } })
      .pipe(
        Effect.mapError((error) =>
          refused(error, "Use a webp, png or jpeg image of a theme you published."),
        ),
      );
    return summaryOf(state);
  });

  const choose = Effect.fn("LocalAccess.theme.choose")(function* (input: LocalThemeInput) {
    if (input.theme === undefined && input.mode === undefined) {
      return yield* invalid("Give a theme, a mode, or both.", "Run theme list to see the choices.");
    }
    if (input.theme === undefined && input.for !== undefined) {
      return yield* invalid("for needs a theme.", "Pass the theme to use for that appearance.");
    }
    const next = "Run theme list to see every theme and the appearances it has.";
    if (input.theme !== undefined) {
      yield* themes
        .select({
          themeId: input.theme,
          ...(input.for === undefined ? {} : { appearance: input.for }),
        })
        .pipe(Effect.mapError((error) => refused(error, next)));
    }
    if (input.mode !== undefined) {
      yield* themes
        .setAppearance({ appearance: input.mode })
        .pipe(Effect.mapError((error) => refused(error, next)));
    }
    return yield* current;
  });

  const remove = Effect.fn("LocalAccess.theme.remove")(function* (themeId: string) {
    const state = yield* themes
      .remove(themeId)
      .pipe(Effect.mapError((error) => refused(error, "Run theme list to see published themes.")));
    return summaryOf(state);
  });

  const guide = themeGuide();

  const run = Effect.fn("LocalAccess.theme")(function* (
    input: LocalThemeInput,
  ): Effect.fn.Return<LocalThemeResult, LocalAccessError> {
    switch (input.action) {
      case "guide":
        return { guide };
      case "list":
        return yield* current;
      case "get":
        return yield* getTheme(yield* requireThemeId(input.theme, "get"));
      case "publish":
        return yield* publish(yield* requireThemeId(input.theme, "publish"), input);
      case "background":
        return yield* background(yield* requireThemeId(input.theme, "background"), input.path);
      case "choose":
        return yield* choose(input);
      case "remove":
        return yield* remove(yield* requireThemeId(input.theme, "remove"));
    }
  });

  return { run };
});
