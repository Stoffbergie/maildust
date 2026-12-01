import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  type ConfinedResult,
  type ConfinedRun,
  hookShutdown,
  runConfined,
  sandboxProfile,
} from "./confinedTool.ts";

const SIPS = "/usr/bin/sips";
const TEXTUTIL = "/usr/bin/textutil";
const SIPS_OUTPUT_LIMIT_BYTES = 64 * 1024;
const PICTURE_FILE_LIMIT_BYTES = 24 * 1024 * 1024;
const TEXT_FILE_LIMIT_BYTES = 1024 * 1024;
const MEMORY_LIMIT_BYTES = 1024 * 1024 * 1024;

export type PictureFormat = "jpeg" | "png";

export interface PictureRequest {
  readonly jobDirectory: string;
  readonly input: string;
  readonly output: string;
  readonly format: PictureFormat;
  /** Fits the longer side to this many pixels. */
  readonly longestSide?: number;
  /** Draws the picture, or a PDF's first page, this many pixels wide. */
  readonly width?: number;
}

export interface DocumentText {
  readonly text: string;
  /** True when the text reached its limit and the rest was left out. */
  readonly cut: boolean;
}

function sizeArguments(request: PictureRequest): ReadonlyArray<string> {
  if (request.width !== undefined) return ["--resampleWidth", String(request.width)];
  if (request.longestSide !== undefined) return ["-Z", String(request.longestSide)];
  return [];
}

function describe(result: ConfinedResult): string {
  return result._tag === "finished" ? `exit ${result.exitCode}` : `stopped: ${result.reason}`;
}

/**
 * macOS's command-line tools for pictures and text, `sips` and `textutil`. Each runs on a file
 * the server wrote into a private job folder, inside a sandbox that lets it read only that file
 * and the system's own libraries, with its CPU time, memory, output and written files capped.
 * When the sandbox cannot be applied the tool does not run at all.
 */
export const makeMacTools = (workDirectory: string, userTemporaryDirectory: string) => {
  hookShutdown();
  const profile = sandboxProfile(workDirectory, userTemporaryDirectory);

  const run = (confined: ConfinedRun) =>
    Effect.promise((signal) => runConfined(profile, confined, signal)).pipe(
      Effect.tap((result) =>
        result._tag === "finished" && result.exitCode === 0
          ? Effect.void
          : Effect.logWarning(`${confined.tool} did not finish: ${describe(result)}.`),
      ),
    );

  /** Writes a smaller picture, or a PDF's first page, as JPEG or PNG. False when it failed. */
  const makePicture = (request: PictureRequest) =>
    run({
      tool: SIPS,
      args: [
        "-s",
        "format",
        request.format,
        ...(request.format === "jpeg" ? ["-s", "formatOptions", "82"] : []),
        ...sizeArguments(request),
        request.input,
        "--out",
        request.output,
      ],
      jobDirectory: request.jobDirectory,
      outputLimitBytes: SIPS_OUTPUT_LIMIT_BYTES,
      fileSizeLimitBytes: PICTURE_FILE_LIMIT_BYTES,
      memoryLimitBytes: MEMORY_LIMIT_BYTES,
    }).pipe(Effect.map((result) => result._tag === "finished" && result.exitCode === 0));

  /** The words of a Word, RTF or OpenDocument file as UTF-8 text, cut at `limitBytes`. */
  const documentText = (jobDirectory: string, input: string, limitBytes: number) =>
    run({
      tool: TEXTUTIL,
      args: ["-convert", "txt", "-encoding", "UTF-8", "-stdout", input],
      jobDirectory,
      outputLimitBytes: limitBytes,
      fileSizeLimitBytes: TEXT_FILE_LIMIT_BYTES,
      memoryLimitBytes: MEMORY_LIMIT_BYTES,
    }).pipe(
      Effect.map((result): Option.Option<DocumentText> => {
        if (result._tag !== "finished" || (result.exitCode !== 0 && !result.cut))
          return Option.none();
        return Option.some({ text: new TextDecoder().decode(result.output), cut: result.cut });
      }),
    );

  return { makePicture, documentText };
};

export type MacTools = ReturnType<typeof makeMacTools>;
