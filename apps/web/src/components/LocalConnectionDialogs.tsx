import { useAtomValue } from "@effect/atom-react";
import type { CreatedLocalConnection } from "@maildust/contracts";
import { useRef, useState } from "react";

import { showToast } from "~/lib/toasts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { desktopSettingsAtom } from "~/state/desktopSettings";
import { createdConnectionAtom, openConnection } from "~/state/localConnections";

import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogTitle, QuestionPopup } from "./ui/dialog";

/** Where an MCP client finds the tool: inside the installed app, or on PATH in development. */
function useToolPath(): string {
  const commandLine = useAtomValue(desktopSettingsAtom).commandLine;
  return commandLine?.path ?? "maildust";
}

function mcpSetup(created: CreatedLocalConnection, toolPath: string): string {
  const setup = {
    mcpServers: {
      maildust: {
        command: toolPath,
        args: ["mcp"],
        env: { MAILDUST_ACCESS_TOKEN: created.token },
      },
    },
  };
  return JSON.stringify(setup, null, 2);
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    showToast({ title: `${what} copied` });
  } catch {
    showToast({ title: `Couldn't copy the ${what.toLowerCase()}`, tone: "error" });
  }
}

function closeCreated() {
  appAtomRegistry.set(createdConnectionAtom, null);
}

/** The new connection's token, shown once in the setup an MCP client takes. */
function CreatedDialog() {
  const created = useAtomValue(createdConnectionAtom);
  const [lastShown, setLastShown] = useState<CreatedLocalConnection | null>(created);
  if (created !== null && created !== lastShown) setLastShown(created);
  const shown = created ?? lastShown;
  const toolPath = useToolPath();
  const mainButton = useRef<HTMLButtonElement>(null);
  const setup = shown === null ? "" : mcpSetup(shown, toolPath);
  return (
    <Dialog
      open={created !== null}
      onOpenChange={(open) => {
        if (!open) closeCreated();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setLastShown(null);
      }}
    >
      <QuestionPopup
        initialFocus={mainButton}
        className="w-[min(560px,calc(100vw-32px))]"
        data-connection-created=""
      >
        {shown === null ? null : (
          <>
            <div className="flex flex-col gap-2">
              <DialogTitle className="text-balance wrap-anywhere text-body font-semibold text-fg">
                {shown.connection.name} is connected
              </DialogTitle>
              <DialogDescription className="text-pretty text-ui text-fg-read">
                Copy its setup now: the token is shown only this once. It may read mail in no
                account yet, so choose its accounts next.
              </DialogDescription>
            </div>
            <pre className="mt-4 overflow-auto overscroll-contain whitespace-pre-wrap break-all rounded-button bg-soft px-4 py-3 font-mono text-meta text-fg-read select-text">
              {setup}
            </pre>
            <div className="flex flex-wrap justify-end gap-2 pt-5">
              <Button tone="plain" onClick={() => void copy(shown.token, "Token")}>
                Copy token
              </Button>
              <Button onClick={() => void copy(setup, "MCP setup")}>Copy MCP setup</Button>
              <Button
                ref={mainButton}
                tone="main"
                onClick={() => {
                  closeCreated();
                  openConnection(shown.connection.id);
                }}
              >
                Choose accounts
              </Button>
            </div>
          </>
        )}
      </QuestionPopup>
    </Dialog>
  );
}

export function LocalConnectionDialogs() {
  return <CreatedDialog />;
}
