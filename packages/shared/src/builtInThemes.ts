import type { ThemeFile } from "@maildust/contracts";

/** The theme Maildust starts with: its own neutral greys, in light and dark. */
export const DEFAULT_THEME_ID = "maildust";

export interface BuiltInTheme {
  readonly id: string;
  readonly file: ThemeFile;
}

function ported(
  name: string,
  light: Readonly<Record<string, string>>,
  dark: Readonly<Record<string, string>>,
): ThemeFile {
  return { name, appearance: "light", colors: light, variants: { dark } };
}

/**
 * Themes that ship with the app. The default names no colours, so it is drawn with the default
 * tokens in both appearances. The rest are T3 Code's built-in palettes, by the roles Maildust
 * draws with.
 */
export const BUILT_IN_THEMES: ReadonlyArray<BuiltInTheme> = [
  { id: DEFAULT_THEME_ID, file: { name: "Maildust", appearance: "dark", variants: { light: {} } } },
  {
    id: "grove",
    file: ported(
      "Grove",
      {
        canvas: "oklch(0.972369 0.005497 157.15)",
        accent: "oklch(0.523295 0.112292 158.089)",
        text: "oklch(0.222003 0.03479 328.979)",
        textMuted: "oklch(0.540472 0.014944 326.176)",
      },
      {
        canvas: "oklch(0.260865 0.02152 162.75)",
        accent: "oklch(0.796228 0.133058 157.319)",
        text: "oklch(0.990339 0.008411 325.64)",
        textMuted: "oklch(0.666747 0.004239 187.292)",
      },
    ),
  },
  {
    id: "ocean",
    file: ported(
      "Ocean",
      {
        canvas: "oklch(0.974199 0.002856 241.597)",
        accent: "oklch(0.536684 0.120219 247.01)",
        text: "oklch(0.222003 0.03479 328.979)",
        textMuted: "oklch(0.541555 0.017468 323.531)",
      },
      {
        canvas: "oklch(0.242641 0.024125 250.573)",
        accent: "oklch(0.758933 0.105833 241.548)",
        text: "oklch(0.990339 0.008411 325.64)",
        textMuted: "oklch(0.652227 0.01149 273.31)",
      },
    ),
  },
  {
    id: "ember",
    file: ported(
      "Ember",
      {
        canvas: "oklch(0.976527 0.002685 60.725)",
        accent: "oklch(0.552831 0.129438 44.656)",
        text: "oklch(0.222003 0.03479 328.979)",
        textMuted: "oklch(0.543023 0.017316 331.964)",
      },
      {
        canvas: "oklch(0.245899 0.019144 42.044)",
        accent: "oklch(0.762174 0.124117 52.082)",
        text: "oklch(0.990339 0.008411 325.64)",
        textMuted: "oklch(0.654017 0.009505 13.287)",
      },
    ),
  },
  {
    id: "iris",
    file: ported(
      "Iris",
      {
        canvas: "oklch(0.976531 0.003855 303.226)",
        accent: "oklch(0.525348 0.15373 294.176)",
        text: "oklch(0.222003 0.03479 328.979)",
        textMuted: "oklch(0.543042 0.018894 325.652)",
      },
      {
        canvas: "oklch(0.225975 0.031062 293.741)",
        accent: "oklch(0.671712 0.169136 293.929)",
        text: "oklch(0.990339 0.008411 325.64)",
        textMuted: "oklch(0.640465 0.016197 304.171)",
      },
    ),
  },
];
