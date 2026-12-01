import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const TOOL_TIME_LIMIT = "10 seconds";
const SIPS = "/usr/bin/sips";
const TEXTUTIL = "/usr/bin/textutil";

export type PictureFormat = "jpeg" | "png";

export interface PictureRequest {
  readonly input: string;
  readonly output: string;
  readonly format: PictureFormat;
  /** Fits the longer side to this many pixels, never enlarging. */
  readonly longestSide?: number;
  /** Draws the picture, or a PDF's first page, this many pixels wide. */
  readonly width?: number;
}

function sizeArguments(request: PictureRequest): ReadonlyArray<string> {
  if (request.width !== undefined) return ["--resampleWidth", String(request.width)];
  if (request.longestSide !== undefined) return ["-Z", String(request.longestSide)];
  return [];
}

/**
 * macOS's command-line tools for pictures and text, run on a file the server wrote and always
 * within a time limit. `sips` and `textutil` are plain command-line tools with no window, Dock
 * icon or app of their own; neither runs scripts from the files it reads.
 */
export const makeMacTools = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const run = (command: string, args: ReadonlyArray<string>) =>
    spawner
      .string(ChildProcess.make(command, args, { forceKillAfter: "1 second", extendEnv: false }))
      .pipe(
        Effect.timeout(TOOL_TIME_LIMIT),
        Effect.asSome,
        Effect.catch((error) =>
          Effect.logWarning(`${command} did not finish.`, error).pipe(
            Effect.as(Option.none<string>()),
          ),
        ),
      );

  /** Writes a smaller picture, or a PDF's first page, as JPEG or PNG. False when it failed. */
  const makePicture = (request: PictureRequest) =>
    run(SIPS, [
      "-s",
      "format",
      request.format,
      ...(request.format === "jpeg" ? ["-s", "formatOptions", "82"] : []),
      ...sizeArguments(request),
      request.input,
      "--out",
      request.output,
    ]).pipe(Effect.map(Option.isSome));

  /** The words of a Word, RTF or OpenDocument file as plain UTF-8 text. */
  const documentText = (input: string) =>
    run(TEXTUTIL, ["-convert", "txt", "-encoding", "UTF-8", "-stdout", input]);

  return { makePicture, documentText };
});

export type MacTools = Effect.Success<typeof makeMacTools>;
