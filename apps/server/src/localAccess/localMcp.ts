import {
  LOCAL_MCP_INSTRUCTIONS,
  LOCAL_MCP_PROTOCOL_VERSION,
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
    readonly outputSchema: unknown;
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

function inputSchemaOf(rpc: LocalRpc): unknown {
  const fields = "fields" in rpc.payloadSchema ? rpc.payloadSchema.fields : {};
  if (Object.keys(fields).length === 0) return Tool.getJsonSchemaFromSchema(Tool.EmptyParams);
  return Tool.getJsonSchemaFromSchema(rpc.payloadSchema);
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
        outputSchema: Tool.getJsonSchemaFromSchema(rpc.successSchema),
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
          serverInfo: { name: "maildust", version: "0.1.0" },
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
      const rpc = LocalRpcGroup.requests.get(name);
      const handler = Object.hasOwn(handlers, name) ? handlers[name] : undefined;
      if (rpc === undefined || handler === undefined) {
        return {
          status: 200 as const,
          body: jsonRpcOk(
            id,
            toolErrorResult(
              new LocalAccessError({
                code: "invalid",
                detail: `There is no tool named ${name}.`,
                next: "Call tools/list to see the available tools.",
              }),
            ),
          ),
        };
      }
      const rawArgs = params["arguments"] === undefined ? {} : params["arguments"];
      const authorized = yield* Effect.result(authorize(connection, rpc, rawArgs));
      if (authorized._tag === "Failure") {
        return {
          status: 200 as const,
          body: jsonRpcOk(id, toolErrorResult(authorized.failure)),
        };
      }
      const decoded = yield* Effect.result(Schema.decodeUnknownEffect(rpc.payloadSchema)(rawArgs));
      if (decoded._tag === "Failure") {
        return {
          status: 200 as const,
          body: jsonRpcOk(
            id,
            toolErrorResult(
              new LocalAccessError({
                code: "invalid",
                detail: `The input is not valid: ${decoded.failure.message.replaceAll(/\s*\n\s*/g, " ")}`,
                next: `Check the input against the ${rpc._tag} tool's schema, then try again.`,
              }),
            ),
          ),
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
        return { status: 200 as const, body: jsonRpcOk(id, toolErrorResult(accessError)) };
      }
      const encoded = yield* Effect.result(
        Schema.encodeUnknownEffect(rpc.successSchema)(exit.value),
      );
      if (encoded._tag === "Failure") {
        return {
          status: 200 as const,
          body: jsonRpcOk(
            id,
            toolErrorResult(
              new LocalAccessError({
                code: "failed",
                detail: "The tool result could not be encoded.",
                next: "Try again in a moment.",
              }),
            ),
          ),
        };
      }
      return {
        status: 200 as const,
        body: jsonRpcOk(id, {
          content: [{ type: "text", text: encodeJsonString(encoded.success) }],
          structuredContent: encoded.success,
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
