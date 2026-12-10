import { EXAMPLES } from "./examples.ts";
import { GUIDE } from "./guide.ts";
import {
  CLI_VERSION,
  kebab,
  makeOperationInfos,
  primaryProperty,
  type OperationInfo,
} from "./operations.ts";

interface PropertySchema {
  readonly type?: string;
  readonly enum?: ReadonlyArray<string>;
  readonly description?: string;
}

interface InputObjectSchema {
  readonly properties?: Readonly<Record<string, PropertySchema>>;
  readonly required?: ReadonlyArray<string>;
}

export interface CliArgSpec {
  readonly name: string;
  readonly cliName: string;
  readonly kind: "string" | "integer" | "boolean" | "array";
  readonly required: boolean;
  readonly enumValues: ReadonlyArray<string> | null;
  readonly description: string;
}

export interface CliOperationManifest extends OperationInfo {
  readonly primaryArg: CliArgSpec | null;
  readonly flags: ReadonlyArray<CliArgSpec>;
  readonly examples: ReadonlyArray<{ readonly command: string; readonly description: string }>;
}

export interface CliManifest {
  readonly version: string;
  readonly guide: string;
  readonly operations: ReadonlyArray<CliOperationManifest>;
}

function argKindOf(property: PropertySchema): CliArgSpec["kind"] {
  if (property.type === "boolean") return "boolean";
  if (property.type === "integer") return "integer";
  if (property.type === "array") return "array";
  return "string";
}

function specFor(name: string, property: PropertySchema, required: boolean): CliArgSpec {
  return {
    name,
    cliName: kebab(name),
    kind: argKindOf(property),
    required,
    enumValues: property.enum ?? null,
    description: property.description ?? "",
  };
}

/** Builds the complete CLI metadata manifest directly from `LocalRpcGroup` for the native Rust binary. */
export function buildCliManifest(): CliManifest {
  const operations: Array<CliOperationManifest> = makeOperationInfos().map((info) => {
    const schema =
      typeof info.input === "object" && info.input !== null
        ? (info.input as InputObjectSchema)
        : null;
    const properties = Object.entries(schema?.properties ?? {});
    const required = schema?.required ?? [];
    const primary = primaryProperty(info.tag, properties, required);
    const primaryArg =
      primary === undefined ? null : specFor(primary[0], primary[1], required.includes(primary[0]));
    const flags = properties
      .filter(([name]) => name !== primary?.[0])
      .map(([name, property]) => specFor(name, property, required.includes(name)));
    const examples = (EXAMPLES[info.tag] ?? []).map((example) => ({
      command: example.command,
      description: example.description ?? "",
    }));
    return { ...info, primaryArg, flags, examples };
  });
  return { version: CLI_VERSION, guide: GUIDE, operations };
}
