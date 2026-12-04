// @effect-diagnostics nodeBuiltinImport:off -- Links the app's command line tool into the user's own bin folder.
import * as NodeFS from "node:fs/promises";
import * as NodePath from "node:path";

const LINK_FOLDER = ".local/bin";
const TOOL_NAME = "maildust";

export interface CommandLineLink {
  readonly linkedAt: string | null;
  readonly problem: string | null;
}

function linkPath(home: string): string {
  return NodePath.join(home, LINK_FOLDER, TOOL_NAME);
}

/** Where the tool is linked, when the link there points at this copy of it. */
export async function linkedAt(home: string, tool: string): Promise<string | null> {
  const link = linkPath(home);
  const target = await NodeFS.readlink(link).catch(() => null);
  return target === tool ? link : null;
}

/**
 * Links `~/.local/bin/maildust` to the tool, replacing an older link but never a file someone
 * else put there. No sudo: the folder is the user's own.
 */
export async function linkTool(home: string, tool: string): Promise<CommandLineLink> {
  const link = linkPath(home);
  const existing = await NodeFS.lstat(link).catch(() => null);
  if (existing !== null && !existing.isSymbolicLink()) {
    return {
      linkedAt: null,
      problem: `${link} is a file Maildust did not put there, so it was left alone.`,
    };
  }
  try {
    await NodeFS.mkdir(NodePath.dirname(link), { recursive: true });
    if (existing !== null) await NodeFS.unlink(link);
    await NodeFS.symlink(tool, link);
    return { linkedAt: link, problem: null };
  } catch {
    return { linkedAt: null, problem: `${link} could not be written.` };
  }
}
