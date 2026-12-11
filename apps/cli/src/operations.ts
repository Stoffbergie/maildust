import {
  formatSchemaDetail,
  LocalAccessError,
  LocalOperation,
  LocalRpcGroup,
  LocalWait,
  WaitOperation,
  type LocalErrorCode,
} from "@maildust/contracts";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";

import desktopPackage from "../../desktop/package.json" with { type: "json" };
import { callOperation } from "./client.ts";
import { EXAMPLES } from "./examples.ts";
import { renderJson, renderJsonLine, renderText } from "./render.ts";

export const CLI_VERSION: string = desktopPackage.version;

/** Exit codes by error, so a script can tell a refusal from a typo from a closed app. */
export const EXIT_CODES: Record<LocalErrorCode, number> = {
  invalid: 2,
  notRunning: 3,
  unauthorized: 4,
  notPermitted: 5,
  notFound: 6,
  unavailable: 7,
  failed: 8,
};

/** Ends the command with an exit code once the error has been printed. */
export class ExitWith extends Schema.TaggedError<ExitWith>()("ExitWith", {
  code: Schema.Number,
}) {
  override get [Runtime.errorExitCode](): number {
    return this.code;
  }
  override readonly [Runtime.errorReported] = false;
}

interface Property {
  readonly type?: string;
  readonly enum?: ReadonlyArray<string>;
  readonly description?: string;
}

interface ObjectSchema {
  readonly properties?: Readonly<Record<string, Property>>;
  readonly required?: ReadonlyArray<string>;
}

type AnyRpc = (typeof LocalRpcGroup)["requests"] extends ReadonlyMap<string, infer R> ? R : never;

export interface OperationInfo {
  readonly tag: string;
  readonly command: string;
  readonly group: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly idempotent: boolean;
  readonly input: unknown;
  readonly output: unknown;
}

export function primaryProperty<T>(
  tag: string,
  properties: ReadonlyArray<readonly [string, T]>,
  required: ReadonlyArray<string>,
): readonly [string, T] | undefined {
  return (
    properties.find(([name]) => name === required[0]) ??
    (tag === "search" ? properties.find(([name]) => name === "query") : undefined)
  );
}

export function kebab(name: string): string {
  return name.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function jsonSchemaOf(schema: Schema.Top): unknown {
  return Schema.toJsonSchemaDocument(schema).schema;
}

function inputSchemaOf(rpc: AnyRpc): ObjectSchema | null {
  const schema = jsonSchemaOf(rpc.payloadSchema);
  if (typeof schema !== "object" || schema === null || !("properties" in schema)) return null;
  return schema as ObjectSchema;
}

function infoOf(rpc: AnyRpc): OperationInfo {
  const operation = Option.getOrThrow(Context.getOption(rpc.annotations, LocalOperation));
  return {
    tag: rpc._tag,
    command: kebab(rpc._tag),
    group: operation.group,
    description: operation.description,
    readOnly: operation.readOnly,
    destructive: operation.destructive,
    idempotent: operation.idempotent,
    input: jsonSchemaOf(rpc.payloadSchema),
    output: jsonSchemaOf(rpc.successSchema),
  };
}

/** Every operation as the CLI and MCP name it, with its group and its input and output schemas. */
export function makeOperationInfos(): ReadonlyArray<OperationInfo> {
  return [...LocalRpcGroup.requests.values()].map(infoOf);
}

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print the result as JSON instead of text."),
  Flag.withDefault(false),
);

function singleFlag(name: string, property: Property) {
  if (property.type === "integer") {
    return Flag.Int(kebab(name)).pipe(Flag.map((value): unknown => value));
  }
  if (property.enum !== undefined) {
    return Flag.Literals(kebab(name), property.enum).pipe(Flag.map((value): unknown => value));
  }
  return Flag.String(kebab(name)).pipe(Flag.map((value): unknown => value));
}

function flagFor(name: string, property: Property, required: boolean) {
  const description = property.description ?? "";
  if (property.type === "boolean") {
    return Flag.Boolean(kebab(name)).pipe(
      Flag.withDescription(description),
      Flag.optional,
      Flag.map((value): unknown => Option.getOrUndefined(value)),
    );
  }
  if (property.type === "array") {
    return Flag.String(kebab(name)).pipe(
      Flag.withDescription(
        `${description} Repeat for more, or give - to read them from stdin, one per line.`.trim(),
      ),
      Flag.atLeast(0),
      Flag.map((values): unknown => (values.length === 0 ? undefined : values)),
    );
  }
  const stdinHint =
    property.type === "string" && (name === "body" || name === "file")
      ? " Or - to read from stdin."
      : "";
  const described = singleFlag(name, property).pipe(
    Flag.withDescription(`${description}${stdinHint}`.trim()),
  );
  if (required) return described;
  return described.pipe(
    Flag.optional,
    Flag.map((value): unknown => Option.getOrUndefined(value)),
  );
}

function argumentFor(name: string, property: Property, required: boolean) {
  const description = property.description ?? "";
  if (property.type === "array") {
    return Argument.String(name).pipe(
      Argument.withDescription(`${description} Or - to read them from stdin, one per line.`.trim()),
      Argument.atLeast(1),
      Argument.map((values): unknown => values),
    );
  }
  if (property.enum !== undefined) {
    const arg = Argument.Literals(name, property.enum).pipe(Argument.withDescription(description));
    return required
      ? arg.pipe(Argument.map((value): unknown => value))
      : arg.pipe(
          Argument.optional,
          Argument.map((value): unknown => Option.getOrUndefined(value)),
        );
  }
  const arg = Argument.String(name).pipe(
    Argument.withDescription(`${description} Or - to read it from stdin.`.trim()),
  );
  return required
    ? arg.pipe(Argument.map((value): unknown => value))
    : arg.pipe(
        Argument.optional,
        Argument.map((value): unknown => Option.getOrUndefined(value)),
      );
}

const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  return yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString);
});

/** Values given as `-` come from stdin: text minus one trailing newline, a list one item per line. */
const withStdin = Effect.fn("cli.withStdin")(function* (fields: Record<string, unknown>) {
  const fromStdin = Object.entries(fields).filter(
    ([, value]) => value === "-" || (Array.isArray(value) && value.includes("-")),
  );
  const listed = fromStdin[0]?.[1];
  if (fromStdin.length > 1 || (Array.isArray(listed) && listed.length > 1)) {
    return yield* new LocalAccessError({
      code: "invalid",
      detail: "Only one value can come from stdin, given alone.",
      next: "Pass the others on the command line.",
    });
  }
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (key !== fromStdin[0]?.[0]) {
      payload[key] = value;
      continue;
    }
    const text = yield* readStdin;
    payload[key] = Array.isArray(value)
      ? text
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "")
      : text.replace(/\r?\n$/, "");
  }
  return payload;
});

const printError = (error: LocalAccessError, json: boolean) =>
  json
    ? Console.error(
        renderJsonLine({ error: { code: error.code, detail: error.detail, next: error.next } }),
      )
    : Console.error(`${error.code}: ${error.detail}\n${error.next}`);

const decodePayload = (rpc: AnyRpc, payload: unknown) =>
  Schema.decodeUnknownEffect(rpc.payloadSchema)(payload).pipe(
    Effect.mapError((issue) => {
      return new LocalAccessError({
        code: "invalid",
        detail: `The input is not valid: ${formatSchemaDetail(issue.message)}`,
        next: `Run maildust ${kebab(rpc._tag)} --help, or maildust schema ${kebab(rpc._tag)}.`,
      });
    }),
  );

const exitWith = (json: boolean) => (error: LocalAccessError) =>
  printError(error, json).pipe(
    Effect.andThen(Effect.fail(new ExitWith({ code: EXIT_CODES[error.code] }))),
  );

function failedBatchChange(rpcTag: string, result: unknown): boolean {
  if (rpcTag !== "update" && rpcTag !== "sweep") return false;
  if (typeof result !== "object" || result === null) return false;
  const record = result as Record<string, unknown>;
  return (
    record["dryRun"] !== true &&
    record["changed"] === 0 &&
    Array.isArray(record["failed"]) &&
    record["failed"].length > 0
  );
}

/** Runs one operation and prints its result to stdout, or its error to stderr with its exit code. */
export const runOperation = (rpc: AnyRpc, fields: Record<string, unknown>, json: boolean) =>
  Effect.gen(function* () {
    const payload: unknown = yield* withStdin(fields);
    const decoded = yield* decodePayload(rpc, payload);
    const result = yield* callOperation(rpc._tag, decoded);
    yield* Console.log(json ? renderJson(result) : renderText(result));
    if (failedBatchChange(rpc._tag, result)) {
      return yield* new ExitWith({ code: EXIT_CODES.failed });
    }
  }).pipe(Effect.catchTag("LocalAccessError", exitWith(json)));

const readWait = Schema.decodeUnknownEffect(LocalWait);

const waitAgain = Effect.fn("cli.waitAgain")(function* (fields: Record<string, unknown>) {
  const payload = yield* withStdin(fields);
  let after = payload["after"];
  while (true) {
    const input = after === undefined ? payload : { ...payload, after };
    const decoded = yield* decodePayload(WaitOperation, input);
    const result = yield* callOperation(WaitOperation._tag, decoded).pipe(
      Effect.flatMap((value) => readWait(value).pipe(Effect.orDie)),
    );
    for (const change of result.changes) yield* Console.log(renderJsonLine(change));
    if (result.more) yield* Console.log(renderJsonLine({ more: true }));
    if (result.missed) yield* Console.log(renderJsonLine({ missed: true }));
    after = result.mark;
  }
});

/**
 * Waits again from each mark until stopped, printing every changed conversation as one JSON
 * line, and `{"more":true}` or `{"missed":true}` when some were not shown.
 */
const followWait = (fields: Record<string, unknown>) =>
  waitAgain(fields).pipe(Effect.catchTag("LocalAccessError", exitWith(true)));

const followFlag = Flag.Boolean("follow").pipe(
  Flag.withDescription(
    "Keep waiting from each mark until stopped, printing each changed conversation as one JSON line.",
  ),
  Flag.withDefault(false),
);

function waitCommand(rpc: AnyRpc, fields: Record<string, CommandField>) {
  const operation = Option.getOrThrow(Context.getOption(rpc.annotations, LocalOperation));
  return Command.make(kebab(rpc._tag), { fields, json: jsonFlag, follow: followFlag }).pipe(
    Command.withDescription(`${operation.description} Needs the ${operation.group} group.`),
    Command.withExamples(EXAMPLES[rpc._tag] ?? []),
    Command.withHandler((input) =>
      input.follow ? followWait(input.fields) : runOperation(rpc, input.fields, input.json),
    ),
  );
}

type CommandField = ReturnType<typeof flagFor> | ReturnType<typeof argumentFor>;

function commandFor(rpc: AnyRpc) {
  const operation = Option.getOrThrow(Context.getOption(rpc.annotations, LocalOperation));
  const schema = inputSchemaOf(rpc);
  const properties = Object.entries(schema?.properties ?? {});
  const required = schema?.required ?? [];
  const primary = primaryProperty(rpc._tag, properties, required);
  const fields: Record<string, CommandField> = {};
  if (primary !== undefined) {
    fields[primary[0]] = argumentFor(kebab(primary[0]), primary[1], required.includes(primary[0]));
  }
  for (const [name, property] of properties) {
    if (name === primary?.[0]) continue;
    fields[name] = flagFor(name, property, required.includes(name));
  }
  if (rpc._tag === WaitOperation._tag) return waitCommand(rpc, fields);
  return Command.make(kebab(rpc._tag), { fields, json: jsonFlag }).pipe(
    Command.withDescription(`${operation.description} Needs the ${operation.group} group.`),
    Command.withExamples(EXAMPLES[rpc._tag] ?? []),
    Command.withHandler((input) => runOperation(rpc, input.fields, input.json)),
  );
}

/** One command per operation, generated from the same contract the server checks. */
export function makeOperationCommands() {
  return [...LocalRpcGroup.requests.values()].map(commandFor);
}
