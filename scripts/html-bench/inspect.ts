// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that reports to its terminal.
import * as NodeFs from "node:fs";

import * as Effect from "effect/Effect";

import { BENCH_ROOT } from "./paths.ts";
import { indexedMessages, openStoreReadOnly, readBody } from "./store.ts";

/** Writes the body the reader would get for each row id to the bench's inspect folder. */
async function main() {
  const rowIds = new Set(process.argv.slice(2).map(Number));
  const store = openStoreReadOnly();
  const folder = `${BENCH_ROOT}/inspect`;
  NodeFs.mkdirSync(folder, { recursive: true });
  for (const message of indexedMessages(store)) {
    if (!rowIds.has(message.rowId)) continue;
    const body = await Effect.runPromise(readBody(store, message));
    NodeFs.writeFileSync(`${folder}/${message.rowId}.html`, body?.html ?? body?.text ?? "");
    console.log(`${message.rowId}: ${body?.html?.length ?? 0} characters of HTML`);
  }
  store.mail.close();
}

await main();
