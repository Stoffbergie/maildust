import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import { Argument, CliConfig, CliError, CliOutput, Command, GlobalFlag } from "effect/cli";

import { TOKEN_VARIABLE, URL_VARIABLE } from "./connection.ts";
import { GUIDE } from "./guide.ts";
import { makeLayerMcp } from "./mcp.ts";
import { CLI_VERSION, ExitWith, makeOperationCommands, makeOperationInfos } from "./operations.ts";
import { renderJson, renderJsonLine } from "./render.ts";

const VERSION = CLI_VERSION;

const guideCommand = Command.make("guide").pipe(
  Command.withDescription(
    "Print the guide for agents: how to read, organise and send mail safely.",
  ),
  Command.withHandler(() => Console.log(GUIDE)),
);

const schemaCommand = Command.make("schema", {
  operation: Argument.String("operation").pipe(
    Argument.withDescription("One operation, such as send or send-status. All when left out."),
    Argument.optional,
  ),
}).pipe(
  Command.withDescription(
    "Print each operation's group, effects, and input and output JSON Schemas, as JSON.",
  ),
  Command.withHandler(({ operation }) =>
    Effect.gen(function* () {
      const infos = makeOperationInfos();
      if (operation._tag === "None") {
        return yield* Console.log(renderJson(infos));
      }
      const found = infos.find(
        (info) => info.command === operation.value || info.tag === operation.value,
      );
      if (found === undefined) {
        yield* Console.error(
          `invalid: There is no operation ${operation.value}.\nRun maildust schema to list them.`,
        );
        return yield* new ExitWith({ code: 2 });
      }
      yield* Console.log(renderJson(found));
    }),
  ),
);

const serveMcp = () =>
  Layer.launch(makeLayerMcp()).pipe(
    Effect.provide(Logger.layer([Logger.withConsoleError(Logger.formatSimple)])),
  );

const mcpCommand = Command.make("mcp").pipe(
  Command.withDescription(
    "Serve every operation this connection may use as MCP tools over stdio, for an MCP client to start. The tool list follows the connection's groups as the owner changes them.",
  ),
  Command.withHandler(serveMcp),
);

const isFalseLiteral = Schema.is(Schema.Literals(["false", "no", "off", "0", "n"]));

/** Whether the command line asks for JSON, read the way the boolean flag parses it. */
function asksForJson(args: ReadonlyArray<string>): boolean {
  let json = false;
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  for (const [index, arg] of options.entries()) {
    if (arg === "--no-json") json = false;
    if (arg.startsWith("--json=")) json = !isFalseLiteral(arg.slice("--json=".length));
    if (arg === "--json") json = !isFalseLiteral(options[index + 1] ?? "");
  }
  return json;
}

/** Help goes to stdout; a command line that does not parse is an invalid error on stderr. */
const presenter = CliOutput.layerPresenter({
  present: (event) => {
    if (event._tag !== "InvalidInvocation") return CliOutput.defaultPresenter.present(event);
    const detail = (event.errors[0]?.message ?? "The command line is not valid.").replaceAll(
      /\s*\n\s*/g,
      " ",
    );
    const next = `Run ${event.commandPath.join(" ")} --help.`;
    if (asksForJson(process.argv.slice(2))) {
      return Console.error(renderJsonLine({ error: { code: "invalid", detail, next } }));
    }
    return Console.error(`invalid: ${detail}\n${next}`);
  },
});

const onlyHelpAndVersion = Layer.succeed(CliConfig.CliConfig)(
  CliConfig.make({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }),
);

if (process.argv.length === 3 && process.argv[2] === "mcp") {
  serveMcp().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
} else {
  const maildust = Command.make("maildust").pipe(
    Command.withDescription(
      `Read, organise, draft and send the owner's mail through the running Maildust app. Each command needs a connection token in ${TOKEN_VARIABLE} or ~/.config/maildust/token; ${URL_VARIABLE} points at another server. Results go to stdout, errors to stderr. Exit codes: 0 done, 2 invalid input, 3 Maildust not running, 4 bad token, 5 not permitted, 6 not found, 7 unavailable, 8 failed. Start with maildust guide.`,
    ),
    Command.withSubcommands([...makeOperationCommands(), schemaCommand, guideCommand, mcpCommand]),
  );

  Command.run(maildust, { version: VERSION }).pipe(
    Effect.catchIf(CliError.isCliError, () => Effect.fail(new ExitWith({ code: 2 }))),
    Effect.provide([presenter, onlyHelpAndVersion, NodeServices.layer]),
    NodeRuntime.runMain,
  );
}
