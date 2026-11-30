// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A development script that writes reports.
import * as NodeFs from "node:fs";
import * as NodeReadline from "node:readline";

import { lookOfFeatures, type MessageKind } from "@mailbridge/shared/messageLook";

import { BENCH_ROOT, SCAN_FILE } from "./paths.ts";
import type { SampledSender } from "./render.ts";
import type { ScannedMessage } from "./scan.ts";

const KINDS: ReadonlyArray<MessageKind> = ["written", "notice", "designed"];
const EXAMPLES_PER_KIND = 20;
/** How many senders of each kind the rendered sample opens, two messages each where it can. */
const SAMPLE_SENDERS: Readonly<Record<MessageKind, number>> = {
  written: 170,
  notice: 170,
  designed: 340,
};
const ALWAYS_SAMPLED = ["onboarding@welcome.kake.co"];

interface SenderTally {
  messages: number;
  readMessages: number;
  newestReadAt: number;
  newestReadKind: MessageKind | null;
  darkVariant: boolean;
}

interface KindTally {
  messages: number;
  senders: Map<string, number>;
  signals: Map<string, number>;
  darkVariants: number;
}

function stableHash(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

async function* scanned(): AsyncGenerator<ScannedMessage> {
  const lines = NodeReadline.createInterface({ input: NodeFs.createReadStream(SCAN_FILE) });
  for await (const line of lines) {
    if (line.trim() !== "") yield JSON.parse(line) as ScannedMessage;
  }
}

function percent(part: number, whole: number): string {
  return `${((part / Math.max(1, whole)) * 100).toFixed(1)}%`;
}

async function main() {
  const tallies = new Map<MessageKind, KindTally>(
    KINDS.map((kind) => [
      kind,
      { messages: 0, senders: new Map(), signals: new Map(), darkVariants: 0 },
    ]),
  );
  const senders = new Map<string, SenderTally>();
  const kindByRow: Record<number, MessageKind> = {};
  let total = 0;
  for await (const message of scanned()) {
    total += 1;
    const look = lookOfFeatures(message.features);
    kindByRow[message.rowId] = look.kind;
    const tally = tallies.get(look.kind);
    if (tally === undefined) continue;
    tally.messages += 1;
    tally.senders.set(message.sender, (tally.senders.get(message.sender) ?? 0) + 1);
    const combination = look.signals.length === 0 ? "none" : look.signals.join("+");
    tally.signals.set(combination, (tally.signals.get(combination) ?? 0) + 1);
    if (look.hasDarkVariant) tally.darkVariants += 1;
    const sender = senders.get(message.sender) ?? {
      messages: 0,
      readMessages: 0,
      newestReadAt: 0,
      newestReadKind: null,
      darkVariant: false,
    };
    sender.messages += 1;
    if (message.isRead) {
      sender.readMessages += 1;
      if (message.receivedAt >= sender.newestReadAt) {
        sender.newestReadAt = message.receivedAt;
        sender.newestReadKind = look.kind;
        sender.darkVariant = look.hasDarkVariant;
      }
    }
    senders.set(message.sender, sender);
  }

  const lines: Array<string> = [
    "# Static pass over every HTML message",
    "",
    `${total} HTML messages from ${senders.size} senders, read through the server's read-only store code.`,
    "",
    "| Kind | Messages | Share | Senders | With a dark variant |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  for (const kind of KINDS) {
    const tally = tallies.get(kind);
    if (tally === undefined) continue;
    lines.push(
      `| ${kind} | ${tally.messages} | ${percent(tally.messages, total)} | ${tally.senders.size} | ${tally.darkVariants} |`,
    );
  }
  for (const kind of KINDS) {
    const tally = tallies.get(kind);
    if (tally === undefined) continue;
    lines.push("", `## ${kind}`, "", "Most common design signals:", "");
    const combinations = [...tally.signals.entries()].toSorted((a, b) => b[1] - a[1]).slice(0, 12);
    for (const [combination, count] of combinations) lines.push(`- ${combination}: ${count}`);
    lines.push("", `${EXAMPLES_PER_KIND} example senders (messages of this kind):`, "");
    const examples = [...tally.senders.entries()]
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, EXAMPLES_PER_KIND);
    for (const [sender, count] of examples) lines.push(`- ${sender} (${count})`);
  }
  NodeFs.writeFileSync(`${BENCH_ROOT}/static/report.md`, `${lines.join("\n")}\n`);
  NodeFs.writeFileSync(`${BENCH_ROOT}/static/kinds.json`, JSON.stringify(kindByRow));

  const sample: Array<SampledSender> = [];
  for (const kind of KINDS) {
    const candidates = [...senders.entries()]
      .filter(([, tally]) => tally.newestReadKind === kind && tally.readMessages > 0)
      .toSorted((a, b) => stableHash(a[0]) - stableHash(b[0]))
      .slice(0, SAMPLE_SENDERS[kind]);
    for (const [sender] of candidates) sample.push({ sender, look: kind });
  }
  for (const sender of ALWAYS_SAMPLED) {
    if (!sample.some((entry) => entry.sender === sender)) {
      sample.unshift({ sender, look: senders.get(sender)?.newestReadKind ?? "designed" });
    }
  }
  const ordered = sample.toSorted(
    (a, b) => stableHash(`${a.sender}#`) - stableHash(`${b.sender}#`),
  );
  const kake = ordered.findIndex((entry) => ALWAYS_SAMPLED.includes(entry.sender));
  if (kake > 0) ordered.unshift(...ordered.splice(kake, 1));
  NodeFs.writeFileSync(`${BENCH_ROOT}/sample.json`, JSON.stringify({ senders: ordered }, null, 1));
  console.log(lines.slice(0, 9).join("\n"));
  console.log(`Sample: ${ordered.length} senders.`);
}

await main();
