// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that reports to its terminal.
import * as NodeFs from "node:fs";

import { messageFeatures, type MessageFeatures } from "@mailbridge/shared/messageLook";
import * as Effect from "effect/Effect";

import { BENCH_ROOT, SCAN_FILE } from "./paths.ts";
import { indexedMessages, openStoreReadOnly, readBody } from "./store.ts";

/** One message as the static pass saw it. Holds counts only, never the message's words. */
export interface ScannedMessage {
  readonly rowId: number;
  readonly mailboxRowId: number;
  readonly conversationId: number;
  readonly isRead: boolean;
  readonly receivedAt: number;
  readonly sender: string;
  readonly htmlLength: number;
  readonly features: MessageFeatures;
}

/**
 * Reads every message body in the store through the server's own read-only store code and writes
 * the features of each HTML body, one line per message. Nothing is held but the line being written.
 */
async function main() {
  NodeFs.mkdirSync(`${BENCH_ROOT}/static`, { recursive: true });
  const store = openStoreReadOnly();
  const messages = indexedMessages(store);
  const output = NodeFs.openSync(`${SCAN_FILE}.partial`, "w");
  const startedAt = performance.now();
  let withHtml = 0;
  let unreadable = 0;
  for (const [index, message] of messages.entries()) {
    const body = await Effect.runPromise(readBody(store, message));
    if (body === null) unreadable += 1;
    const html = body?.html ?? null;
    if (html !== null && html.trim() !== "") {
      withHtml += 1;
      const scanned: ScannedMessage = {
        ...message,
        htmlLength: html.length,
        features: messageFeatures(html),
      };
      NodeFs.writeSync(output, `${JSON.stringify(scanned)}\n`);
    }
    if (index % 5_000 === 0) {
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(0);
      const heap = (process.memoryUsage().heapUsed / 1e6).toFixed(0);
      console.log(`${index}/${messages.length} read, ${withHtml} HTML, ${seconds}s, ${heap} MB`);
    }
  }
  NodeFs.closeSync(output);
  NodeFs.renameSync(`${SCAN_FILE}.partial`, SCAN_FILE);
  store.mail.close();
  console.log(
    `Done: ${messages.length} messages, ${withHtml} with HTML, ${unreadable} without a readable file.`,
  );
}

if (import.meta.main) await main();
