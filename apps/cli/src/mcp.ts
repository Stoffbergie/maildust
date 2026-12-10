import {
  formatSchemaDetail,
  LOCAL_MCP_INSTRUCTIONS,
  LocalAccessError,
  LocalOperation,
  LocalRpcGroup,
  type ActionGroup,
  type LocalErrorCode,
} from "@maildust/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

import { callOperation, fetchGroupsIfRunning } from "./client.ts";
import { CLI_VERSION } from "./operations.ts";

const REFRESH_EVERY = Duration.seconds(30);
/** While Maildust is closed, a tool call may start it; its tools are listed soon after. */
const REFRESH_WHILE_CLOSED = Duration.seconds(2);
/** A check that gets no answer in time leaves the tools as they were. */
const CHECK_WITHIN = Duration.seconds(5);
const ALWAYS_LISTED = "overview";
/** Operations that reach past this Mac: sending mail, and unsubscribing through a list's link. */
const OPEN_WORLD = new Set(["send", "unsubscribe"]);
/** Answers that mean the connection's tools are gone: the app closed, or the owner took access away. */
const LOSES_TOOLS = new Set<LocalErrorCode>(["notRunning", "unauthorized", "notPermitted"]);

/** A refused call, as the tool's error text: the code, what happened and what to do. */
class ToolFailure extends Schema.TaggedError<ToolFailure>()("ToolFailure", {
  code: Schema.String,
  detail: Schema.String,
  next: Schema.String,
}) {
  override get message(): string {
    return `${this.code}: ${this.detail} ${this.next}`;
  }
  override readonly [Runtime.errorReported] = false;
}

type AnyRpc = (typeof LocalRpcGroup)["requests"] extends ReadonlyMap<string, infer R> ? R : never;

const rpcs: ReadonlyArray<AnyRpc> = [...LocalRpcGroup.requests.values()];

function operationOf(rpc: AnyRpc) {
  return Option.getOrThrow(Context.getOption(rpc.annotations, LocalOperation));
}

const groupByTool = new Map<string, ActionGroup>(
  rpcs.map((rpc) => [rpc._tag, operationOf(rpc).group]),
);

/**
 * The input as JSON Schema. A tool without parameters still takes an empty object, which MCP needs
 * typed as one. The handler checks the input itself, so a bad call gets an invalid error back.
 */
function parametersOf(rpc: AnyRpc) {
  const fields = "fields" in rpc.payloadSchema ? rpc.payloadSchema.fields : {};
  if (Object.keys(fields).length === 0) return Tool.getJsonSchemaFromSchema(Tool.EmptyParams);
  return Tool.getJsonSchemaFromSchema(rpc.payloadSchema);
}

function toolFor(rpc: AnyRpc) {
  const operation = operationOf(rpc);
  return Tool.dynamic(rpc._tag, {
    description: operation.description,
    parameters: parametersOf(rpc),
    success: rpc.successSchema,
    failure: ToolFailure,
  })
    .annotate(Tool.Readonly, operation.readOnly)
    .annotate(Tool.Destructive, operation.destructive)
    .annotate(Tool.Idempotent, operation.idempotent)
    .annotate(Tool.OpenWorld, OPEN_WORLD.has(rpc._tag));
}

function invalidInput(rpc: AnyRpc, issue: Schema.SchemaError) {
  return new LocalAccessError({
    code: "invalid",
    detail: `The input is not valid: ${formatSchemaDetail(issue.message)}`,
    next: `Check the input against the ${rpc._tag} tool's schema, then try again.`,
  });
}

function sameGroups(left: ReadonlyArray<string> | null, right: ReadonlyArray<string> | null) {
  if (left === null || right === null) return left === right;
  return left.length === right.length && left.every((group) => right.includes(group));
}

/**
 * Which groups the connection has, as last read from the app; null until the app has answered.
 * Tools outside them are not listed, and the client is told when they change.
 */
const makeGroups = () => {
  let known: ReadonlyArray<string> | null = null;
  const visible = (tool: string) => {
    if (tool === ALWAYS_LISTED) return true;
    const group = groupByTool.get(tool);
    return known !== null && group !== undefined && known.includes(group);
  };
  const refresh = Effect.fn("mcp.refreshGroups")(function* () {
    const groups = yield* fetchGroupsIfRunning().pipe(
      Effect.timeout(CHECK_WITHIN),
      Effect.catchTag("LocalAccessError", (error) =>
        Effect.succeed(LOSES_TOOLS.has(error.code) ? null : known),
      ),
      Effect.orElseSucceed(() => known),
    );
    const changed = !sameGroups(groups, known);
    known = groups;
    return changed;
  });
  const nextCheck = () => (known === null ? REFRESH_WHILE_CLOSED : REFRESH_EVERY);
  return { visible, refresh, nextCheck };
};

/**
 * Builds the MCP server layer lazily so plain CLI commands never construct MCP JSON Schemas.
 * One tool per operation, using the same contract the CLI uses; the first look at the connection
 * completes before the first request is read.
 */
export function makeLayerMcp() {
  const tools: ReadonlyArray<Tool.Any> = rpcs.map(toolFor);
  const MaildustToolkit = Toolkit.make(...tools);
  const handlers = Object.fromEntries(
    rpcs.map((rpc) => [
      rpc._tag,
      (parameters: unknown) =>
        Schema.decodeUnknownEffect(rpc.payloadSchema)(
          parameters === undefined ? {} : parameters,
        ).pipe(
          Effect.mapError((issue) => invalidInput(rpc, issue)),
          Effect.flatMap((payload) => callOperation(rpc._tag, payload)),
          Effect.catchTag("LocalAccessError", (error) =>
            Effect.fail(
              new ToolFailure({ code: error.code, detail: error.detail, next: error.next }),
            ),
          ),
        ),
    ]),
  );
  const toolkitRegistrations: Layer.Layer<never, never, FileSystem.FileSystem> = McpServer.toolkit(
    MaildustToolkit,
  ).pipe(Layer.provide(MaildustToolkit.toLayer(handlers as never)));
  const layerGroups = Layer.unwrap(
    Effect.sync(() => {
      const groups = makeGroups();
      const visibility = McpServer.visibility(
        ({ target }: McpServer.MiddlewareOptions) => Effect.succeed(groups.visible(target)),
        { global: true },
      );
      const follow = Layer.effectDiscard(
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          yield* groups.refresh();
          yield* Effect.suspend(() => Effect.sleep(groups.nextCheck())).pipe(
            Effect.andThen(groups.refresh()),
            Effect.flatMap((changed) =>
              changed ? server.notifications["notifications/tools/list_changed"]({}) : Effect.void,
            ),
            Effect.forever,
            Effect.forkScoped,
          );
        }),
      );
      return Layer.mergeAll(visibility, follow);
    }),
  );
  return McpServer.layerStdio({
    name: "maildust",
    version: CLI_VERSION,
    instructions: LOCAL_MCP_INSTRUCTIONS,
    protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18],
    registrations: Layer.mergeAll(toolkitRegistrations, layerGroups),
  });
}
