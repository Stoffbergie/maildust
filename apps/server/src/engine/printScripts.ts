// @effect-diagnostics globalConsole:off -- A command-line tool that prints to its terminal.
import { AccountId, type MessageAction } from "@maildust/contracts";

import type { MailScript, ScriptMailbox } from "./MailScripting.ts";
import { messageActionScript } from "./scripts/messageActionScripts.ts";
import {
  deleteAutosavedDraftsScript,
  deleteImportedScript,
  importMailboxScript,
  keepMailInvisibleScript,
  redirectAndSendScript,
} from "./scripts/sendScripts.ts";

const USAGE = `Prints every AppleScript Maildust can send to Mail, without running any of them.

  node apps/server/src/engine/printScripts.ts [account-uuid] [mailbox-path] [message-id] [destination-path]

The arguments default to sample values. Mailbox paths use slashes, such as "[Gmail]/All Mail".`;

const SAMPLE_ACCOUNT = "9F3C2A1E-0000-4000-8000-SAMPLE000001";
const SAMPLE_MAILBOX = "INBOX";
const SAMPLE_MESSAGE_ID = "123456";
const SAMPLE_DESTINATION = "Receipts";
const SAMPLE_ARCHIVE = "Archive";
const SAMPLE_PACKAGE =
  "/Users/you/Library/Application Support/Maildust/outgoing/MaildustSample1a2b3c4d.mbox";
const SAMPLE_IMPORTED_PATH = ["Import-2", "MaildustSample1a2b3c4d"];

function print(script: MailScript, note: string): void {
  console.log(`===== ${script.name} — ${note}`);
  console.log(script.source);
  console.log("");
}

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}

const accountId = AccountId.make(args[0] ?? SAMPLE_ACCOUNT);
const sourcePath = (args[1] ?? SAMPLE_MAILBOX).split("/");
const messageIds = [args[2] ?? SAMPLE_MESSAGE_ID];
const destinationPath = (args[3] ?? SAMPLE_DESTINATION).split("/");

const source: ScriptMailbox = { accountId, path: sourcePath, isLocal: false };
const archive: ScriptMailbox = { accountId, path: [SAMPLE_ARCHIVE], isLocal: false };
const destination: ScriptMailbox = { accountId, path: destinationPath, isLocal: false };

const actions: ReadonlyArray<{
  readonly action: MessageAction["_tag"];
  readonly destination: ScriptMailbox | null;
  readonly note: string;
}> = [
  { action: "markRead", destination: null, note: "proven" },
  { action: "markUnread", destination: null, note: "proven" },
  { action: "flag", destination: null, note: "proven" },
  { action: "unflag", destination: null, note: "proven" },
  { action: "trash", destination: null, note: "proven" },
  { action: "archive", destination: archive, note: "NOT YET RUN against Mail" },
  { action: "move", destination, note: "NOT YET RUN against Mail" },
];

console.log(
  "##### Message actions (one message; many messages in one mailbox repeat the try block)\n",
);
for (const entry of actions) {
  print(
    messageActionScript({
      action: entry.action,
      source,
      messageIds,
      destination: entry.destination,
    }),
    entry.note,
  );
}

console.log("##### A complete send, in order\n");
console.log(
  "Before the import, the server writes the built message to <package>/mbox. The import folder\n" +
    "(`Import` or `Import-<N>`) is read back from the store; the one below is a sample.\n",
);
print(importMailboxScript(SAMPLE_PACKAGE), "1. proven");
print(keepMailInvisibleScript(), "2. only while Mail is hidden; NOT YET RUN against Mail");
print(
  redirectAndSendScript({
    importedPath: SAMPLE_IMPORTED_PATH,
    accountId,
    sender: "you@example.com",
    to: ["first@example.com", "Zoë.second@example.org"],
    cc: ["copy@example.com"],
    bcc: ["hidden@example.com"],
  }),
  "3. proven route; the sender read-back guard and the pre-send error wrapper are new",
);
print(deleteImportedScript(SAMPLE_IMPORTED_PATH), "4. described in AGENTS.md, not in the spike");
print(
  deleteAutosavedDraftsScript({
    drafts: { accountId, path: ["Drafts"], isLocal: false },
    messageId: "<00000000-0000-4000-8000-000000000000@example.com>",
  }),
  "5. after the Sent copy is waited for; NOT YET RUN against Mail",
);
