// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that reports to its terminal.
import { messageLook } from "@mailbridge/shared/messageLook";

type Classify = (html: string) => unknown;

/** Stylesheets and markup built to make a careless scanner go back over the same text again and again. */
const HOSTILE: Readonly<Record<string, (size: number) => string>> = {
  "unterminated @font-face": (size) => `<style>${"@font-face { src: url(a) ".repeat(size)}</style>`,
  "unterminated @import": (size) => `<style>${"@import url(x) ".repeat(size)}</style>`,
  "unterminated style": (size) => `${"<style>a{}".repeat(size)}`,
  "colour rules without end": (size) => `<style>${"color: ".repeat(size)}</style>`,
  "unterminated link": (size) => `${"<link x ".repeat(size)}`,
};

/** Times a classifier on each hostile input, at two sizes so growth shows. */
export function timeHostile(label: string, classify: Classify) {
  for (const [name, build] of Object.entries(HOSTILE)) {
    const times = [5_000, 20_000].map((size) => {
      const html = build(size);
      const started = performance.now();
      classify(html);
      return `${(html.length / 1000).toFixed(0)}k chars: ${(performance.now() - started).toFixed(1)} ms`;
    });
    console.log(`${label.padEnd(7)} ${name.padEnd(26)} ${times.join("   ")}`);
  }
}

if (import.meta.main) {
  const which = process.argv[2] ?? "after";
  if (which === "before") {
    const before = (await import("./.tmp/messageLookBefore.ts")) as { messageLook: Classify };
    timeHostile("before", before.messageLook);
  } else {
    timeHostile("after", messageLook);
  }
}
