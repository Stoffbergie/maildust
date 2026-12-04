import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ThemeAppearance,
  ThemeChoice,
  type ThemeEntry,
  ThemeRefusedError,
  type ThemeState,
} from "@maildust/contracts";
import { BUILT_IN_THEMES, DEFAULT_THEME_ID } from "@maildust/shared/builtInThemes";
import { themeAppearances } from "@maildust/shared/themePalette";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import { Themes } from "./Themes.ts";

const REAL_FILE_NAME = "theme.json";
const SAMPLE_FILE_NAME = "theme-sample.json";

const DEFAULT_CHOICE: ThemeChoice = {
  appearance: "system",
  light: DEFAULT_THEME_ID,
  dark: DEFAULT_THEME_ID,
};

const ChoiceJson = Schema.fromJsonString(ThemeChoice);
const decodeChoice = Schema.decodeUnknownEffect(ChoiceJson);
const encodeChoice = Schema.encodeEffect(ChoiceJson);
const sameChoice = Schema.toEquivalence(ThemeChoice);

const BUILT_IN_ENTRIES: ReadonlyArray<ThemeEntry> = BUILT_IN_THEMES.map((theme) => ({
  id: theme.id,
  source: "builtIn",
  file: theme.file,
}));

const NOT_SAVED = "The theme could not be saved.";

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
    setAppearance: Effect.fn("Themes.setAppearance")(function* (input) {
      return yield* choose((state) =>
        Effect.succeed({ ...state.choice, appearance: input.appearance }),
      );
    }),
  });
});

/** The theme choice, kept in Maildust's application support folder; the made-up mailbox keeps its own file. */
export const layer = Layer.effect(Themes, make).pipe(Layer.provide(NodeServices.layer));
