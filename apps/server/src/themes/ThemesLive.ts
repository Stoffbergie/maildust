import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ThemeAppearance,
  ThemeChoice,
  type ThemeEntry,
  ThemeFile,
  ThemeId,
  ThemeRefusedError,
  type ThemeState,
  MAX_THEME_BACKGROUND_BYTES,
  MAX_THEME_FILES,
  THEME_BACKGROUND_TYPES,
  THEME_CSS_MAX_LENGTH,
} from "@maildust/contracts";
import { BUILT_IN_THEMES, DEFAULT_THEME_ID } from "@maildust/shared/builtInThemes";
import { isBuiltInThemeId, themeFileProblem } from "@maildust/shared/themeFileCheck";
import { themeAppearances } from "@maildust/shared/themePalette";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { Themes } from "./Themes.ts";

const REAL_FILE_NAME = "theme.json";
const SAMPLE_FILE_NAME = "theme-sample.json";
const THEMES_FOLDER = "themes";
const THEME_FILE_SUFFIX = ".json";
const MAX_THEME_FILE_BYTES = 6 * THEME_CSS_MAX_LENGTH + 16 * 1024;
const FOLDER_SETTLE = "150 millis";
const REWATCH_DELAY = "5 seconds";

const DEFAULT_CHOICE: ThemeChoice = {
  appearance: "system",
  light: DEFAULT_THEME_ID,
  dark: DEFAULT_THEME_ID,
};

const ChoiceJson = Schema.fromJsonString(ThemeChoice);
const decodeChoice = Schema.decodeUnknownEffect(ChoiceJson);
const encodeChoice = Schema.encodeEffect(ChoiceJson);
const sameChoice = Schema.toEquivalence(ThemeChoice);
const ThemeFileJson = Schema.fromJsonString(ThemeFile);
const decodeThemeFile = Schema.decodeUnknownEffect(ThemeFileJson);
const decodePublishedFile = Schema.decodeUnknownEffect(ThemeFile);
const encodeThemeFile = Schema.encodeEffect(ThemeFileJson);
const isThemeId = Schema.is(ThemeId);

const BUILT_IN_ENTRIES: ReadonlyArray<ThemeEntry> = BUILT_IN_THEMES.map((theme) => ({
  id: theme.id,
  source: "builtIn",
  file: theme.file,
}));

const NOT_SAVED = "The theme could not be saved.";
const NOT_PUBLISHED = "could not be written. The themes folder may be full or not writable.";

/** Why a theme file can't have this id, or null when it can. */
function themeIdProblem(themeId: string): string | null {
  if (!isThemeId(themeId)) {
    return `"${themeId}" is not a theme id. Use lower-case letters, digits and dashes, up to 48.`;
  }
  if (isBuiltInThemeId(themeId)) return `"${themeId}" is a built-in theme. Use another id.`;
  return null;
}

function otherAppearance(appearance: ThemeAppearance): ThemeAppearance {
  return appearance === "dark" ? "light" : "dark";
}

function chosenWith(choice: ThemeChoice, theme: ThemeEntry, only?: ThemeAppearance): ThemeChoice {
  if (only !== undefined) return { ...choice, [only]: theme.id };
  const appearances = themeAppearances(theme.file);
  const light = appearances.includes("light") ? theme.id : choice.light;
  const dark = appearances.includes("dark") ? theme.id : choice.dark;
  const single = appearances.length === 1 ? appearances[0] : undefined;
  const heldInOther = single !== undefined && choice.appearance === otherAppearance(single);
  const appearance = heldInOther && single !== undefined ? single : choice.appearance;
  return { appearance, light, dark };
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* Config.String("HOME");
  const directory = `${home}/Library/Application Support/Maildust`;
  const fileName = config.adapters.store === "fake" ? SAMPLE_FILE_NAME : REAL_FILE_NAME;
  const path = `${directory}/${fileName}`;

  const themesDirectory = `${directory}/${THEMES_FOLDER}`;
  const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  let loaded = DEFAULT_CHOICE;
  if (exists) {
    const read = yield* fileSystem.readFileString(path).pipe(
      Effect.flatMap((text) => decodeChoice(text)),
      Effect.result,
    );
    if (read._tag === "Success") loaded = read.success;
    else yield* Effect.logWarning("The theme choice could not be read; the default is used.");
  }
  const current = yield* SubscriptionRef.make<ThemeState>({
    choice: loaded,
    themes: BUILT_IN_ENTRIES,
  });
  const writes = yield* Semaphore.make(1);

  const findBackground = Effect.fn("Themes.findBackground")(function* (themeId: string) {
    for (const type of THEME_BACKGROUND_TYPES) {
      const path = `${themesDirectory}/${themeId}.${type.extension}`;
      const info = yield* fileSystem.lstat(path).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      if (Number(info.value.size) > MAX_THEME_BACKGROUND_BYTES) continue;
      const changed = Option.getOrUndefined(info.value.mtime)?.getTime() ?? 0;
      return Option.some({ ...type, path, revision: `${changed}-${info.value.size}` });
    }
    return Option.none();
  });

  const readFolderTheme = Effect.fn("Themes.readFolderTheme")(function* (name: string) {
    const themeId = name.slice(0, -THEME_FILE_SUFFIX.length);
    const skip = (reason: string) =>
      Effect.as(Effect.logWarning(`Theme file ${name} is skipped. ${reason}`), null);
    const idProblem = themeIdProblem(themeId);
    if (idProblem !== null) return yield* skip(idProblem);
    const filePath = `${themesDirectory}/${name}`;
    const info = yield* fileSystem.stat(filePath);
    if (info.type !== "File") return yield* skip("It is not a file.");
    if (Number(info.size) > MAX_THEME_FILE_BYTES) {
      return yield* skip(`It is larger than ${MAX_THEME_FILE_BYTES} bytes.`);
    }
    const decoded = yield* fileSystem.readFileString(filePath).pipe(
      Effect.flatMap((text) => decodeThemeFile(text)),
      Effect.result,
    );
    if (decoded._tag === "Failure")
      return yield* skip("It is not a theme file in T3 Code's format.");
    const problem = themeFileProblem(decoded.success);
    if (problem !== null) return yield* skip(`It ${problem}`);
    const background = yield* findBackground(themeId);
    const entry: ThemeEntry = {
      id: themeId,
      source: "folder",
      file: decoded.success,
      ...(Option.isSome(background) ? { background: background.value.revision } : {}),
    };
    return entry;
  });

  const readFolder = Effect.gen(function* () {
    const names = yield* fileSystem
      .readDirectory(themesDirectory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const themeNames = names
      .filter((name) => name.endsWith(THEME_FILE_SUFFIX))
      .toSorted()
      .slice(0, MAX_THEME_FILES);
    const entries = yield* Effect.forEach(themeNames, (name) =>
      readFolderTheme(name).pipe(Effect.orElseSucceed(() => null)),
    );
    return entries.filter((entry) => entry !== null);
  });

  const refreshFolder = readFolder.pipe(
    Effect.flatMap((folder) =>
      SubscriptionRef.update(current, (state) => ({
        ...state,
        themes: [...BUILT_IN_ENTRIES, ...folder],
      })),
    ),
  );

  yield* fileSystem.makeDirectory(themesDirectory, { recursive: true }).pipe(Effect.ignore);
  yield* refreshFolder;
  yield* fileSystem.watch(themesDirectory).pipe(
    Stream.debounce(FOLDER_SETTLE),
    Stream.runForEach(() => writes.withPermits(1)(refreshFolder)),
    Effect.ignore,
    Effect.andThen(Effect.sleep(REWATCH_DELAY)),
    Effect.forever,
    Effect.forkScoped,
  );

  const save = Effect.fn("Themes.save")(
    function* (choice: ThemeChoice) {
      const text = yield* encodeChoice(choice);
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      const temporary = `${path}.tmp`;
      yield* fileSystem.writeFileString(temporary, text);
      yield* fileSystem.rename(temporary, path);
    },
    Effect.tapError(() => Effect.logWarning("The theme choice could not be saved.")),
    Effect.mapError(() => new ThemeRefusedError({ reason: NOT_SAVED })),
  );

  const choose = Effect.fn("Themes.choose")(function* (
    next: (state: ThemeState) => Effect.Effect<ThemeChoice, ThemeRefusedError>,
  ) {
    const state = yield* SubscriptionRef.get(current);
    const choice = yield* next(state);
    if (sameChoice(choice, state.choice)) return state;
    const updated = { ...state, choice };
    yield* Effect.uninterruptible(
      save(choice).pipe(Effect.andThen(SubscriptionRef.set(current, updated))),
    );
    return updated;
  }, writes.withPermits(1));

  return Themes.of({
    state: SubscriptionRef.get(current),
    changes: SubscriptionRef.changes(current),
    select: Effect.fn("Themes.select")(function* (input) {
      return yield* choose((state) => {
        const theme = state.themes.find((candidate) => candidate.id === input.themeId);
        if (theme === undefined) {
          const known = state.themes.map((candidate) => candidate.id).join(", ");
          return Effect.fail(
            new ThemeRefusedError({
              themeId: input.themeId,
              reason: `There is no theme "${input.themeId}". Themes: ${known}.`,
              missing: true,
            }),
          );
        }
        const only = input.appearance;
        if (only !== undefined && !themeAppearances(theme.file).includes(only)) {
          return Effect.fail(
            new ThemeRefusedError({
              themeId: theme.id,
              reason: `Theme "${theme.id}" has no ${only} colours.`,
            }),
          );
        }
        return Effect.succeed(chosenWith(state.choice, theme, only));
      });
    }),
    publish: Effect.fn("Themes.publish")(function* (input) {
      const refuse = (reason: string) => new ThemeRefusedError({ themeId: input.themeId, reason });
      const idProblem = themeIdProblem(input.themeId);
      if (idProblem !== null) return yield* refuse(idProblem);
      const file = yield* decodePublishedFile(input.file).pipe(
        Effect.mapError((error) =>
          refuse(`Theme "${input.themeId}" is not in T3 Code's format. ${error.message}`),
        ),
      );
      const problem = themeFileProblem(file);
      if (problem !== null) return yield* refuse(`Theme "${input.themeId}" ${problem}`);
      const notPublished = refuse(`Theme "${input.themeId}" ${NOT_PUBLISHED}`);
      const text = yield* encodeThemeFile(file).pipe(Effect.mapError(() => notPublished));
      if (Buffer.byteLength(text) > MAX_THEME_FILE_BYTES) {
        return yield* refuse(
          `Theme "${input.themeId}" is larger than ${MAX_THEME_FILE_BYTES} bytes.`,
        );
      }
      const destination = `${themesDirectory}/${input.themeId}${THEME_FILE_SUFFIX}`;
      const temporary = `${destination}.tmp`;
      const write = Effect.gen(function* () {
        yield* fileSystem.makeDirectory(themesDirectory, { recursive: true });
        const names = yield* fileSystem.readDirectory(themesDirectory);
        const themeFiles = names.filter((name) => name.endsWith(THEME_FILE_SUFFIX));
        const replacing = themeFiles.includes(`${input.themeId}${THEME_FILE_SUFFIX}`);
        if (!replacing && themeFiles.length >= MAX_THEME_FILES) {
          return yield* refuse(`The themes folder already holds ${MAX_THEME_FILES} theme files.`);
        }
        yield* fileSystem.writeFileString(temporary, text);
        yield* fileSystem.rename(temporary, destination);
        yield* refreshFolder;
        return yield* SubscriptionRef.get(current);
      }).pipe(
        Effect.catchTag("PlatformError", () =>
          fileSystem
            .remove(temporary, { force: true })
            .pipe(Effect.ignore, Effect.andThen(Effect.fail(notPublished))),
        ),
      );
      return yield* writes.withPermits(1)(Effect.uninterruptible(write));
    }),
    setBackground: Effect.fn("Themes.setBackground")(function* (input) {
      const refuse = (reason: string) => new ThemeRefusedError({ themeId: input.themeId, reason });
      const state = yield* SubscriptionRef.get(current);
      const theme = state.themes.find((candidate) => candidate.id === input.themeId);
      if (theme === undefined) {
        return yield* new ThemeRefusedError({
          themeId: input.themeId,
          reason: `There is no theme "${input.themeId}".`,
          missing: true,
        });
      }
      if (theme.source === "builtIn") {
        return yield* refuse(
          `"${input.themeId}" is a built-in theme, which takes no background image. Publish a theme of your own.`,
        );
      }
      const image = input.image;
      if (image !== undefined) {
        const known = THEME_BACKGROUND_TYPES.some((type) => type.extension === image.extension);
        if (!known) return yield* refuse("A background image must be a webp, png or jpeg file.");
        if (image.bytes.byteLength > MAX_THEME_BACKGROUND_BYTES) {
          return yield* refuse(
            `A background image can be at most ${MAX_THEME_BACKGROUND_BYTES / 1024 / 1024} MB.`,
          );
        }
      }
      const write = Effect.gen(function* () {
        if (image !== undefined) {
          const destination = `${themesDirectory}/${input.themeId}.${image.extension}`;
          const temporary = `${destination}.tmp`;
          yield* fileSystem.writeFile(temporary, image.bytes);
          yield* fileSystem.rename(temporary, destination);
        }
        for (const type of THEME_BACKGROUND_TYPES) {
          if (type.extension === image?.extension) continue;
          const path = `${themesDirectory}/${input.themeId}.${type.extension}`;
          yield* fileSystem.remove(path, { force: true });
        }
        yield* refreshFolder;
        return yield* SubscriptionRef.get(current);
      }).pipe(
        Effect.mapError(() =>
          refuse(`The background of theme "${input.themeId}" could not be written.`),
        ),
      );
      return yield* writes.withPermits(1)(Effect.uninterruptible(write));
    }),
    remove: Effect.fn("Themes.remove")(function* (themeId) {
      const refuse = (reason: string) => new ThemeRefusedError({ themeId, reason });
      if (isBuiltInThemeId(themeId)) {
        return yield* refuse(`"${themeId}" is a built-in theme, which cannot be removed.`);
      }
      const state = yield* SubscriptionRef.get(current);
      const published = state.themes.some(
        (theme) => theme.id === themeId && theme.source === "folder",
      );
      if (!published) {
        return yield* new ThemeRefusedError({
          themeId,
          reason: `There is no published theme "${themeId}".`,
          missing: true,
        });
      }
      const removeFiles = Effect.gen(function* () {
        yield* fileSystem.remove(`${themesDirectory}/${themeId}${THEME_FILE_SUFFIX}`, {
          force: true,
        });
        for (const type of THEME_BACKGROUND_TYPES) {
          yield* fileSystem.remove(`${themesDirectory}/${themeId}.${type.extension}`, {
            force: true,
          });
        }
        yield* refreshFolder;
      }).pipe(Effect.mapError(() => refuse(`Theme "${themeId}" could not be removed.`)));
      yield* writes.withPermits(1)(Effect.uninterruptible(removeFiles));
      const instead = (chosen: string) => (chosen === themeId ? DEFAULT_THEME_ID : chosen);
      return yield* choose((latest) =>
        Effect.succeed({
          ...latest.choice,
          light: instead(latest.choice.light),
          dark: instead(latest.choice.dark),
        }),
      );
    }),
    background: Effect.fn("Themes.background")(function* (themeId) {
      const state = yield* SubscriptionRef.get(current);
      const listed = state.themes.some((theme) => theme.id === themeId && theme.background);
      if (!listed) return Option.none();
      const found = yield* findBackground(themeId);
      if (Option.isNone(found)) return Option.none();
      const bytes = yield* fileSystem.readFile(found.value.path).pipe(Effect.option);
      if (Option.isNone(bytes) || bytes.value.byteLength > MAX_THEME_BACKGROUND_BYTES) {
        return Option.none();
      }
      return Option.some({ bytes: bytes.value, contentType: found.value.contentType });
    }),
    setAppearance: Effect.fn("Themes.setAppearance")(function* (input) {
      return yield* choose((state) =>
        Effect.succeed({ ...state.choice, appearance: input.appearance }),
      );
    }),
  });
});

/**
 * The theme choice, kept in Maildust's application support folder (the made-up mailbox keeps its
 * own file), and the theme files in its themes folder, followed as they change.
 */
export const layer = Layer.effect(Themes, make).pipe(Layer.provide(NodeServices.layer));
