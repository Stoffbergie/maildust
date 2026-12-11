import {
  LOCAL_MCP_INSTRUCTIONS,
  LOCAL_MCP_PROTOCOL_VERSION,
  formatSchemaDetail,
  LocalAccessError,
  LocalCaller,
  LocalOperation,
  LocalRpcGroup,
  type ActionGroup,
  type LocalActivityOutcome,
  type LocalConnection,
} from "@maildust/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import desktopPackage from "../../../desktop/package.json" with { type: "json" };

const ALWAYS_LISTED = "overview";
const OPEN_WORLD = new Set(["send", "unsubscribe"]);

export type LocalRpc =
  (typeof LocalRpcGroup)["requests"] extends ReadonlyMap<string, infer R> ? R : never;

interface McpToolDescriptor {
  readonly group: ActionGroup;
  readonly tool: {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: unknown;
    readonly annotations: {
      readonly readOnlyHint: boolean;
      readonly destructiveHint: boolean;
      readonly idempotentHint: boolean;
      readonly openWorldHint: boolean;
    };
  };
}

let cachedTools: ReadonlyArray<McpToolDescriptor> | null = null;
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MIN_SAFE = Number.MIN_SAFE_INTEGER;

function compactJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compactJsonSchema);
  if (!Predicate.isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "additionalProperties" && entry === true) continue;
    if (key === "maximum" && entry === MAX_SAFE) continue;
    if (key === "minimum" && entry === MIN_SAFE) continue;
    out[key] = compactJsonSchema(entry);
  }
  return out;
}

function inputSchemaOf(rpc: LocalRpc): unknown {
  const fields = "fields" in rpc.payloadSchema ? rpc.payloadSchema.fields : {};
  if (Object.keys(fields).length === 0) {
    return { type: "object", properties: {}, additionalProperties: false };
  }
  const raw = compactJsonSchema(Tool.getJsonSchemaFromSchema(rpc.payloadSchema));
  if (!Predicate.isObject(raw)) return raw;
  return {
    ...raw,
    properties: Predicate.isObject(raw["properties"]) ? raw["properties"] : {},
    additionalProperties: false,
  };
}

function allowedFieldNames(rpc: LocalRpc): ReadonlyArray<string> {
  if (!("fields" in rpc.payloadSchema)) return [];
  return Object.keys(rpc.payloadSchema.fields);
}

function getToolDescriptors(): ReadonlyArray<McpToolDescriptor> {
  if (cachedTools !== null) return cachedTools;
  const descriptors: Array<McpToolDescriptor> = [];
  for (const rpc of LocalRpcGroup.requests.values()) {
    const operation = Option.getOrThrow(Context.getOption(rpc.annotations, LocalOperation));
    descriptors.push({
      group: operation.group,
      tool: {
        name: rpc._tag,
        description: operation.description,
        inputSchema: inputSchemaOf(rpc),
        annotations: {
          readOnlyHint: operation.readOnly,
          destructiveHint: operation.destructive,
          idempotentHint: operation.idempotent,
          openWorldHint: OPEN_WORLD.has(rpc._tag),
        },
      },
    });
  }
  cachedTools = descriptors;
  return descriptors;
}

function jsonRpcOk(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolErrorResult(error: LocalAccessError) {
  return {
    content: [{ type: "text", text: `${error.code}: ${error.detail} ${error.next}` }],
    isError: true,
  };
}

export type LocalHandler = (
  payload: never,
) => Effect.Effect<unknown, LocalAccessError, LocalCaller>;

export type LocalHandlerMap = Readonly<Record<string, LocalHandler>>;

export type LogLocalActivity = (
  connection: LocalConnection,
  tag: string,
  payload: unknown,
  outcome: LocalActivityOutcome,
  durationMillis?: number,
) => Effect.Effect<void>;

export type AuthorizeLocalOperation = (
  connection: LocalConnection,
  rpc: { readonly _tag: string; readonly annotations: Context.Context<never> },
  payload: unknown,
) => Effect.Effect<void, LocalAccessError>;

export type LocalCallOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: LocalAccessError };

/** Validates, authorizes, runs, logs, and encodes a single local operation. */
export const executeLocalOperation = Effect.fn("LocalAccess.executeLocalOperation")(
  function* (options: {
    readonly connection: LocalConnection;
    readonly name: string;
    readonly rawArgs: unknown;
    readonly handlers: LocalHandlerMap;
    readonly authorize: AuthorizeLocalOperation;
    readonly logActivity: LogLocalActivity;
    readonly outcomeOf: (exit: Exit.Exit<unknown, unknown>) => LocalActivityOutcome;
    readonly unknownOperation: (name: string) => {
      readonly detail: string;
      readonly next: string;
    };
    readonly invalidNext: (rpcTag: string) => string;
  }): Effect.fn.Return<LocalCallOutcome> {
    const {
      connection,
      name,
      rawArgs,
      handlers,
      authorize,
      logActivity,
      outcomeOf,
      unknownOperation,
      invalidNext,
    } = options;
    const rpc = LocalRpcGroup.requests.get(name);
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (rpc === undefined || handler === undefined) {
      const unknown = unknownOperation(name);
      return {
        ok: false,
        error: new LocalAccessError({
          code: "invalid",
          detail: unknown.detail,
          next: unknown.next,
        }),
      };
    }
    const authorized = yield* Effect.result(authorize(connection, rpc, rawArgs));
    if (authorized._tag === "Failure") {
      return { ok: false, error: authorized.failure };
    }
    if (Predicate.isObject(rawArgs) && !Array.isArray(rawArgs)) {
      const allowedKeys = allowedFieldNames(rpc);
      const allowedSet = new Set(allowedKeys);
      const unknownKeys = Object.keys(rawArgs).filter((key) => !allowedSet.has(key));
      if (unknownKeys.length > 0) {
        return {
          ok: false,
          error: new LocalAccessError({
            code: "invalid",
            detail: `Unknown field(s) for ${rpc._tag}: ${unknownKeys.join(", ")}.`,
            next:
              allowedKeys.length === 0
                ? `${rpc._tag} takes no arguments.`
                : `Allowed fields for ${rpc._tag}: ${allowedKeys.join(", ")}.`,
          }),
        };
      }
    }
    const decoded = yield* Effect.result(Schema.decodeUnknownEffect(rpc.payloadSchema)(rawArgs));
    if (decoded._tag === "Failure") {
      return {
        ok: false,
        error: new LocalAccessError({
          code: "invalid",
          detail: `The input is not valid: ${formatSchemaDetail(decoded.failure.message)}`,
          next: invalidNext(rpc._tag),
        }),
      };
    }
    const startedAt = yield* Clock.currentTimeMillis;
    const exit = yield* Effect.exit(
      handler(decoded.success as never).pipe(
        Effect.provideService(LocalCaller, connection),
        Effect.onExit((callExit) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((finishedAt) =>
              logActivity(
                connection,
                rpc._tag,
                decoded.success,
                outcomeOf(callExit),
                Math.max(0, Math.round(finishedAt - startedAt)),
              ),
            ),
          ),
        ),
      ),
    );
    if (Exit.isFailure(exit)) {
      const err = Cause.findErrorOption(exit.cause);
      const accessError =
        Option.isSome(err) && Schema.is(LocalAccessError)(err.value)
          ? err.value
          : new LocalAccessError({
              code: "failed",
              detail: "The call failed unexpectedly.",
              next: "Try again in a moment.",
            });
      return { ok: false, error: accessError };
    }
    const encoded = yield* Effect.result(Schema.encodeUnknownEffect(rpc.successSchema)(exit.value));
    if (encoded._tag === "Failure") {
      return {
        ok: false,
        error: new LocalAccessError({
          code: "failed",
          detail: "The operation result could not be encoded.",
          next: "Try again in a moment.",
        }),
      };
    }
    return { ok: true, value: encoded.success };
  },
);

/** Handles one MCP JSON-RPC message over HTTP for an already-authenticated connection. */
export const handleMcpMessage = Effect.fn("LocalAccess.handleMcpMessage")(function* (options: {
  readonly connection: LocalConnection;
  readonly body: unknown;
  readonly handlers: LocalHandlerMap;
  readonly authorize: AuthorizeLocalOperation;
  readonly logActivity: LogLocalActivity;
  readonly outcomeOf: (exit: Exit.Exit<unknown, unknown>) => LocalActivityOutcome;
}) {
  const { connection, body, handlers, authorize, logActivity, outcomeOf } = options;
  if (!Predicate.isObject(body) || Array.isArray(body)) {
    return { status: 200 as const, body: jsonRpcError(null, -32600, "Invalid Request") };
  }
  const hasId = "id" in body && body["id"] !== undefined;
  const id = hasId ? body["id"] : null;
  const method = typeof body["method"] === "string" ? body["method"] : "";
  const params = Predicate.isObject(body["params"]) ? body["params"] : {};

  if (!hasId) {
    return { status: 202 as const, body: null };
  }

  switch (method) {
    case "initialize": {
      return {
        status: 200 as const,
        body: jsonRpcOk(id, {
          protocolVersion: LOCAL_MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: "maildust", version: desktopPackage.version },
          instructions: LOCAL_MCP_INSTRUCTIONS,
        }),
      };
    }
    case "ping":
      return { status: 200 as const, body: jsonRpcOk(id, {}) };
    case "tools/list": {
      const tools = getToolDescriptors()
        .filter(
          (entry) => entry.tool.name === ALWAYS_LISTED || connection.groups.includes(entry.group),
        )
        .map((entry) => entry.tool);
      return { status: 200 as const, body: jsonRpcOk(id, { tools }) };
    }
    case "tools/call": {
      const name = typeof params["name"] === "string" ? params["name"] : "";
      const outcome = yield* executeLocalOperation({
        connection,
        name,
        rawArgs: params["arguments"] === undefined ? {} : params["arguments"],
        handlers,
        authorize,
        logActivity,
        outcomeOf,
        unknownOperation: (toolName) => ({
          detail: `There is no tool named ${toolName}.`,
          next: "Call tools/list to see the available tools.",
        }),
        invalidNext: (rpcTag) =>
          `Check the input against the ${rpcTag} tool's schema, then try again.`,
      });
      if (!outcome.ok) {
        return { status: 200 as const, body: jsonRpcOk(id, toolErrorResult(outcome.error)) };
      }
      const guideText =
        Predicate.isObject(outcome.value) &&
        Object.keys(outcome.value).length === 1 &&
        typeof outcome.value["guide"] === "string"
          ? outcome.value["guide"]
          : null;
      return {
        status: 200 as const,
        body: jsonRpcOk(id, {
          content: [{ type: "text", text: guideText ?? encodeJsonString(outcome.value) }],
        }),
      };
    }
    default:
      return {
        status: 200 as const,
        body: jsonRpcError(id, -32601, `Method not found: ${method}`),
      };
  }
});
