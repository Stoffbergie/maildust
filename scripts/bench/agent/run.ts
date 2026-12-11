// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off -- Repeatable end-to-end benchmark and edge-case regression suite for the Maildust CLI and MCP server.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { performance } from "node:perf_hooks";

interface CheckResult {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

interface MetricResult {
  readonly id: string;
  readonly value: number;
  readonly unit: "B" | "ms" | "%";
  readonly budget?: number;
}

interface CliRun {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

const BIDI_PATTERN = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function parseArgValue(argv: ReadonlyArray<string>, flag: string): string | undefined {
  const prefix = `${flag}=`;
  const inline = argv.find((arg) => arg.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  return argv[index + 1];
}

function ensureBuilt(
  repoRoot: string,
  skipBuild: boolean,
): { readonly serverBin: string; readonly cliBin: string } {
  const serverBin = NodePath.join(repoRoot, "apps/server/dist/bin.mjs");
  const debugCli = NodePath.join(repoRoot, "apps/mcp-pipe/target/debug/maildust-mcp");
  const releaseCli = NodePath.join(repoRoot, "apps/mcp-pipe/target/release/maildust-mcp");
  if (!skipBuild) {
    const serverRes = NodeChildProcess.spawnSync(
      "pnpm",
      ["--filter", "@maildust/server", "build"],
      {
        cwd: repoRoot,
        stdio: "inherit",
      },
    );
    if (serverRes.status !== 0) throw new Error("Failed to build @maildust/server");
    const rustRes = NodeChildProcess.spawnSync(
      "cargo",
      ["build", "--manifest-path", "apps/mcp-pipe/Cargo.toml", "--locked", "--bin", "maildust-mcp"],
      { cwd: repoRoot, stdio: "inherit" },
    );
    if (rustRes.status !== 0) throw new Error("Failed to build maildust-mcp");
    return { serverBin, cliBin: debugCli };
  }
  const cliBin = NodeFS.existsSync(debugCli) ? debugCli : releaseCli;
  if (!NodeFS.existsSync(serverBin) || !NodeFS.existsSync(cliBin)) {
    throw new Error(`Missing built binaries (${serverBin} or ${cliBin}). Run without --no-build.`);
  }
  return { serverBin, cliBin };
}

class McpClient {
  private readonly child: NodeChildProcess.ChildProcessWithoutNullStreams;
  private readonly pending = new Map<
    number,
    { readonly resolve: (raw: string) => void; readonly reject: (err: Error) => void }
  >();
  private nextId = 1;

  constructor(cliBin: string, env: NodeJS.ProcessEnv) {
    this.child = NodeChildProcess.spawn(cliBin, ["mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const rl = NodeReadline.createInterface({ input: this.child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (trimmed === "") return;
      try {
        const parsed = JSON.parse(trimmed) as { readonly id?: number };
        if (typeof parsed.id === "number") {
          const waiter = this.pending.get(parsed.id);
          if (waiter !== undefined) {
            this.pending.delete(parsed.id);
            waiter.resolve(trimmed);
          }
        }
      } catch {
        return;
      }
    });
    this.child.on("exit", (code, signal) => {
      const err = new Error(
        `maildust mcp exited early (code=${String(code)}, signal=${String(signal)})`,
      );
      for (const [id, waiter] of this.pending) {
        this.pending.delete(id);
        waiter.reject(err);
      }
    });
  }

  async request(
    method: string,
    params?: unknown,
  ): Promise<{
    readonly raw: string;
    readonly json: Record<string, unknown>;
    readonly durationMs: number;
  }> {
    const id = this.nextId;
    this.nextId += 1;
    const payload =
      params === undefined
        ? { jsonrpc: "2.0", id, method }
        : { jsonrpc: "2.0", id, method, params };
    const started = performance.now();
    const raw = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (line) => {
          clearTimeout(timer);
          resolve(line);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
    return {
      raw,
      json: JSON.parse(raw) as Record<string, unknown>,
      durationMs: performance.now() - started,
    };
  }

  notify(method: string, params?: unknown): void {
    const payload =
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async callTool(name: string, args: Record<string, unknown>) {
    const res = await this.request("tools/call", { name, arguments: args });
    const result = res.json["result"] as
      | {
          readonly isError?: boolean;
          readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
          readonly structuredContent?: Record<string, unknown>;
        }
      | undefined;
    const text = result?.content?.[0]?.text ?? "";
    let data: Record<string, unknown> | undefined;
    if (result?.isError !== true && text.startsWith("{")) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        data = undefined;
      }
    }
    return {
      rawBytes: Buffer.byteLength(res.raw, "utf8"),
      durationMs: res.durationMs,
      isError: result?.isError === true,
      hasStructuredContent: result?.structuredContent !== undefined,
      text,
      data,
    };
  }

  close(): void {
    this.child.stdin.end();
    this.child.kill("SIGTERM");
  }
}

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (NodeFS.existsSync(path)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

interface BenchContext {
  readonly tmpHome: string;
  readonly mcp: McpClient;
  readonly runCli: (args: ReadonlyArray<string>, stdin?: string) => CliRun;
  readonly runCliJson: <T>(args: ReadonlyArray<string>, stdin?: string) => T;
  readonly recordMetric: (
    id: string,
    value: number,
    unit: MetricResult["unit"],
    budget?: number,
  ) => void;
  readonly runCheck: (
    id: string,
    fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
  ) => Promise<void>;
}

async function runMcpChecks(ctx: BenchContext): Promise<{
  readonly firstAccountId: string;
  readonly listRows: ReadonlyArray<{ readonly handle: string; readonly subject: string }>;
}> {
  const toolsList = await ctx.mcp.request("tools/list");
  const toolsListBytes = Buffer.byteLength(toolsList.raw, "utf8");
  const tools =
    (toolsList.json["result"] as { readonly tools?: ReadonlyArray<Record<string, unknown>> })
      ?.tools ?? [];
  ctx.recordMetric("mcp.toolsListBytes", toolsListBytes, "B", 17_000);

  await ctx.runCheck("mcp.toolSurfaceLean", async () => {
    const names = new Set(tools.map((t) => String(t["name"] ?? "")));
    const allStrict = tools.every((t) => {
      const schema = t["inputSchema"] as Record<string, unknown> | undefined;
      return (
        schema !== undefined &&
        typeof schema["properties"] === "object" &&
        schema["properties"] !== null &&
        schema["additionalProperties"] === false
      );
    });
    const ok =
      tools.length <= 18 &&
      allStrict &&
      names.has("conversations") &&
      !names.has("conversation") &&
      names.has("theme") &&
      !names.has("themeGuide") &&
      !names.has("publishTheme");
    return {
      passed: ok,
      detail: `${tools.length} tools (${toolsListBytes} B), all strict additionalProperties:false, theme + conversations consolidated`,
    };
  });

  await ctx.runCheck("mcp.unsubscribeDestructive", async () => {
    const unsubTool = tools.find((t) => t["name"] === "unsubscribe");
    const ok =
      (unsubTool?.["annotations"] as Record<string, unknown> | undefined)?.["destructiveHint"] ===
      true;
    return { passed: ok, detail: "unsubscribe marks destructiveHint:true" };
  });

  const ovDefault = await ctx.mcp.callTool("overview", {});
  const ovAll = await ctx.mcp.callTool("overview", { mailboxes: "all" });
  const ovAllAccounts =
    (ovAll.data?.["accounts"] as ReadonlyArray<{
      readonly id: string;
      readonly mailboxes?: ReadonlyArray<{ readonly handle: string; readonly role?: string }>;
    }>) ?? [];
  const firstAccountId = String(ovAllAccounts[0]?.id ?? "");
  const secondAccountId = String(ovAllAccounts[1]?.id ?? "");
  const firstMailbox = String(
    ovAllAccounts.flatMap((account) => account.mailboxes ?? [])[0]?.handle ?? "",
  );
  const firstCustomMailbox = String(
    (
      (ovDefault.data?.["accounts"] as ReadonlyArray<{
        readonly mailboxes?: ReadonlyArray<{ readonly handle: string; readonly role?: string }>;
      }>) ?? []
    ).flatMap((account) => account.mailboxes ?? [])[0]?.handle ?? "",
  );

  await ctx.runCheck("mcp.overviewNarrowing", async () => {
    const ovRoles = await ctx.mcp.callTool("overview", { mailboxes: "roles" });
    const ovNone = await ctx.mcp.callTool("overview", { mailboxes: "none" });
    const ovOne = await ctx.mcp.callTool("overview", {
      accounts: [firstAccountId],
      mailboxes: "roles",
    });
    const savingsPct = Number(
      (((ovAll.rawBytes - ovDefault.rawBytes) / Math.max(1, ovAll.rawBytes)) * 100).toFixed(1),
    );
    const defaultMailboxes = (
      (ovDefault.data?.["accounts"] as ReadonlyArray<{
        readonly mailboxes?: ReadonlyArray<{ readonly role?: string }>;
      }>) ?? []
    ).flatMap((account) => account.mailboxes ?? []);
    const noneAccounts =
      (ovNone.data?.["accounts"] as ReadonlyArray<{ readonly mailboxes?: unknown }>) ?? [];
    ctx.recordMetric("mcp.overviewDefaultBytes", ovDefault.rawBytes, "B", 2_200);
    ctx.recordMetric("mcp.overviewAllBytes", ovAll.rawBytes, "B", 5_000);
    ctx.recordMetric("mcp.overviewNoneBytes", ovNone.rawBytes, "B", 1_800);
    ctx.recordMetric("mcp.overviewOneAccountBytes", ovOne.rawBytes, "B", 1_000);
    ctx.recordMetric("mcp.overviewDefaultSavingsPct", savingsPct, "%");
    return {
      passed:
        !ovDefault.isError &&
        !ovAll.isError &&
        !ovRoles.isError &&
        !ovNone.isError &&
        !ovOne.isError &&
        !ovDefault.hasStructuredContent &&
        ovDefault.data?.["windowOpen"] === false &&
        defaultMailboxes.every((mailbox) => mailbox.role === undefined) &&
        noneAccounts.every((account) => account.mailboxes === undefined) &&
        ((ovOne.data?.["accounts"] as ReadonlyArray<unknown>) ?? []).length === 1 &&
        savingsPct >= 55,
      detail: `all=${ovAll.rawBytes}B -> default(custom)=${ovDefault.rawBytes}B (-${savingsPct}%), none=${ovNone.rawBytes}B, windowOpen=false`,
    };
  });

  await ctx.runCheck("mcp.compactEmailPayloads", async () => {
    const list15 = await ctx.mcp.callTool("list", { limit: 15 });
    const rows15 =
      (list15.data?.["conversations"] as ReadonlyArray<{ readonly handle: string }>) ?? [];
    const batch5 = await ctx.mcp.callTool("conversations", {
      conversations: rows15.slice(0, 5).map((r) => r.handle),
    });
    const guideRes = await ctx.mcp.callTool("theme", { action: "guide" });
    ctx.recordMetric("mcp.list15Bytes", list15.rawBytes, "B", 5_400);
    ctx.recordMetric("mcp.conversations5Bytes", batch5.rawBytes, "B", 7_500);
    ctx.recordMetric("mcp.themeGuideBytes", guideRes.rawBytes, "B", 4_000);
    return {
      passed:
        !list15.isError &&
        !batch5.isError &&
        !guideRes.isError &&
        !list15.hasStructuredContent &&
        !batch5.hasStructuredContent &&
        !guideRes.text.startsWith('{"guide":'),
      detail: `list15=${list15.rawBytes}B, conversations5=${batch5.rawBytes}B, themeGuide=${guideRes.rawBytes}B (raw markdown)`,
    };
  });

  await ctx.runCheck("mcp.rejectUnknownKeys", async () => {
    const unknownList = await ctx.mcp.callTool("list", { accountId: firstAccountId, limit: 3 });
    const unknownOverview = await ctx.mcp.callTool("overview", { mailbox: "none" });
    const unknownTheme = await ctx.mcp.callTool("theme", { action: "list", foo: "bar" });
    return {
      passed:
        unknownList.isError &&
        unknownList.text.includes("accountId") &&
        unknownOverview.isError &&
        unknownOverview.text.includes("mailbox") &&
        unknownTheme.isError &&
        unknownTheme.text.includes("foo"),
      detail: "unknown keys rejected with allowed-field hints instead of silently ignored",
    };
  });

  await ctx.runCheck("mcp.badAccountHint", async () => {
    const badAccount = await ctx.mcp.callTool("overview", { accounts: ["acct-does-not-exist"] });
    return {
      passed:
        badAccount.isError &&
        badAccount.text.toLowerCase().includes("overview") &&
        badAccount.text.includes("without an accounts filter"),
      detail: badAccount.text,
    };
  });

  const listRes = await ctx.mcp.callTool("list", { limit: 15 });
  const listRows =
    (listRes.data?.["conversations"] as ReadonlyArray<{
      readonly handle: string;
      readonly subject: string;
    }>) ?? [];

  await ctx.runCheck("edge.wrongHandleKindAndBatchResilience", async () => {
    const firstConv = listRows[0]?.handle ?? "";
    const convRes = await ctx.mcp.callTool("conversations", { conversations: [firstConv] });
    const firstMsg = String(
      (
        (
          (convRes.data?.["conversations"] as ReadonlyArray<{
            readonly messages?: ReadonlyArray<{ readonly handle: string }>;
          }>) ?? []
        )[0]?.messages ?? []
      )[0]?.handle ?? "",
    );
    const wrongConvSingle = await ctx.mcp.callTool("conversations", { conversations: [firstMsg] });
    const malformedConvSingle = await ctx.mcp.callTool("conversations", {
      conversations: ["not-a-handle"],
    });
    const bothFailedBatch = await ctx.mcp.callTool("conversations", {
      conversations: [firstMsg, firstMailbox],
    });
    const updateMalformed = await ctx.mcp.callTool("update", {
      conversations: ["not-a-handle"],
      action: "read",
    });
    const wrongMsg = await ctx.mcp.callTool("message", { message: firstConv });
    const malformedMsg = await ctx.mcp.callTool("message", { message: "not-a-handle" });
    const badLinkMsg = await ctx.mcp.callTool("message", {
      message: "maildust-link://message?bad=1",
    });
    const malformedAtt = await ctx.mcp.callTool("attachment", { attachment: "not-a-handle" });
    const mixedBatch = await ctx.mcp.callTool("conversations", {
      conversations: [firstConv, firstMsg, firstConv],
    });
    const batchConvs = (mixedBatch.data?.["conversations"] as ReadonlyArray<unknown>) ?? [];
    const batchFailed =
      (mixedBatch.data?.["failed"] as ReadonlyArray<{
        readonly handle: string;
        readonly reason: string;
      }>) ?? [];
    return {
      passed:
        wrongConvSingle.isError &&
        wrongConvSingle.text.includes("message handle") &&
        malformedConvSingle.isError &&
        malformedConvSingle.text.startsWith("invalid:") &&
        bothFailedBatch.isError &&
        bothFailedBatch.text.includes(firstMsg) &&
        bothFailedBatch.text.includes(firstMailbox) &&
        updateMalformed.isError &&
        updateMalformed.text.startsWith("invalid:") &&
        wrongMsg.isError &&
        wrongMsg.text.includes("conversation handle") &&
        malformedMsg.isError &&
        malformedMsg.text.includes("message handle (m...)") &&
        !malformedMsg.text.includes(". at [") &&
        badLinkMsg.isError &&
        badLinkMsg.text.startsWith("invalid:") &&
        badLinkMsg.text.includes("conversations") &&
        malformedAtt.isError &&
        malformedAtt.text.includes("attachment handle (a...)") &&
        !malformedAtt.text.includes(". at [") &&
        !mixedBatch.isError &&
        batchConvs.length === 1 &&
        batchFailed.length === 1 &&
        batchFailed[0]?.handle === firstMsg,
      detail:
        "single and all-failed batches fail with all reasons, update/bad-link reject as invalid, handle schemas name exact prefix without `. at [`",
    };
  });

  await ctx.runCheck("edge.mutuallyExclusiveAndBlank", async () => {
    const conflictList = await ctx.mcp.callTool("list", { place: "trash", mailbox: firstMailbox });
    const conflictSearch = await ctx.mcp.callTool("search", {
      place: "inbox",
      mailbox: firstMailbox,
    });
    const blankSearch = await ctx.mcp.callTool("search", { query: "   " });
    const emptySearch = await ctx.mcp.callTool("search", {});
    const noAttachmentsSearch = await ctx.mcp.callTool("search", {
      query: "dinner",
      attachments: false,
      limit: 10,
    });
    const noAttachmentRows =
      (noAttachmentsSearch.data?.["conversations"] as ReadonlyArray<{
        readonly attachments?: boolean;
      }>) ?? [];
    const readOnlyList = await ctx.mcp.callTool("list", { unread: false, limit: 10 });
    const readOnlyRows =
      (readOnlyList.data?.["conversations"] as ReadonlyArray<{
        readonly unread?: number;
      }>) ?? [];
    const cliNoAttachments = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly attachments?: boolean }>;
    }>(["search", "dinner", "--no-attachments", "--limit", "10", "--json"]);
    const cliReadOnly = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly unread?: number }>;
    }>(["list", "--no-unread", "--limit", "10", "--json"]);
    const cliBadBool = ctx.runCli(["list", "--unread=maybe"]);
    const cliEmptyBool = ctx.runCli(["list", "--unread="]);
    const cliBadJsonBool = ctx.runCli(["list", "--json=bogus"]);
    const cliNegatedWithVal = ctx.runCli(["list", "--no-unread=true"]);
    const listHelp = ctx.runCli(["list", "--help"]);
    const blockHelp = ctx.runCli(["block", "--help"]);
    const unsubHelp = ctx.runCli(["unsubscribe", "--help"]);
    const blankPeople = await ctx.mcp.callTool("people", { query: "   " });
    const invertedDates = await ctx.mcp.callTool("list", {
      after: "2026-12-10T00:00:00Z",
      before: "2026-12-01T00:00:00Z",
    });
    const wrongAccountMailbox = await ctx.mcp.callTool("list", {
      mailbox: firstMailbox,
      account: secondAccountId,
    });
    return {
      passed:
        conflictList.isError &&
        conflictList.text.includes("not both") &&
        conflictSearch.isError &&
        conflictSearch.text.includes("not both") &&
        blankSearch.isError &&
        blankSearch.text.includes("blank") &&
        emptySearch.isError &&
        emptySearch.text.includes("at least one filter") &&
        !noAttachmentsSearch.isError &&
        noAttachmentRows.length >= 1 &&
        noAttachmentRows.every((row) => row.attachments !== true) &&
        !readOnlyList.isError &&
        readOnlyRows.length >= 1 &&
        readOnlyRows.every((row) => row.unread === undefined) &&
        cliNoAttachments.conversations.length >= 1 &&
        cliNoAttachments.conversations.every((row) => row.attachments !== true) &&
        cliReadOnly.conversations.length >= 1 &&
        cliReadOnly.conversations.every((row) => row.unread === undefined) &&
        cliBadBool.status === 2 &&
        cliBadBool.stderr.includes("Expected true or false") &&
        cliEmptyBool.status === 2 &&
        cliBadJsonBool.status === 2 &&
        cliBadJsonBool.stderr.includes("Expected true or false") &&
        cliNegatedWithVal.status === 2 &&
        cliNegatedWithVal.stderr.includes("takes no value") &&
        listHelp.stdout.includes("--no-unread") &&
        blockHelp.stdout.includes("sender to block") &&
        unsubHelp.stdout.includes("list to unsubscribe from") &&
        blankPeople.isError &&
        blankPeople.text.startsWith("invalid:") &&
        invertedDates.isError &&
        invertedDates.text.includes("earlier than before") &&
        wrongAccountMailbox.isError &&
        wrongAccountMailbox.text.includes(firstAccountId),
      detail:
        "place+mailbox, blank/empty search, after>before, cross-account mailbox rejected; MCP and CLI enforce attachments:false and unread:false",
    };
  });

  await ctx.runCheck("mcp.filterOnlyAndForgivingSearch", async () => {
    const attOnly = await ctx.mcp.callTool("search", { attachments: true, limit: 10 });
    const fromDisplay = await ctx.mcp.callTool("search", {
      from: ["Lena Fischer <Lena.Fischer@fastpost.example>"],
      limit: 10,
    });
    const badFrom = await ctx.mcp.callTool("search", { from: ["lena"] });
    const byMailbox =
      firstCustomMailbox === ""
        ? { isError: false }
        : await ctx.mcp.callTool("search", { mailbox: firstCustomMailbox, limit: 5 });
    const cliAtt = ctx.runCliJson<{ readonly conversations: ReadonlyArray<unknown> }>([
      "search",
      "--attachments",
      "--limit",
      "10",
      "--json",
    ]);
    const cliFrom = ctx.runCliJson<{ readonly conversations: ReadonlyArray<unknown> }>([
      "search",
      "--from",
      "Lena Fischer <LENA.FISCHER@FASTPOST.EXAMPLE>",
      "--json",
    ]);
    const attCount = ((attOnly.data?.["conversations"] as ReadonlyArray<unknown>) ?? []).length;
    const fromCount = ((fromDisplay.data?.["conversations"] as ReadonlyArray<unknown>) ?? [])
      .length;
    return {
      passed:
        !attOnly.isError &&
        !fromDisplay.isError &&
        !byMailbox.isError &&
        badFrom.isError &&
        badFrom.text.includes("people") &&
        attCount >= 3 &&
        fromCount >= 1 &&
        cliAtt.conversations.length >= 3 &&
        cliFrom.conversations.length >= 1,
      detail: `forgiving from ("Name <UPPER>"=${fromCount}, non-email rejected), mailbox search, attachments=${attCount}`,
    };
  });

  await ctx.runCheck("mcp.compactActivityAndPaging", async () => {
    const full6 = await ctx.mcp.callTool("activity", { limit: 6 });
    const page1 = await ctx.mcp.callTool("activity", { limit: 3 });
    const entriesAll = (full6.data?.["entries"] as ReadonlyArray<Record<string, unknown>>) ?? [];
    const entries1 = (page1.data?.["entries"] as ReadonlyArray<Record<string, unknown>>) ?? [];
    const nextOffset = page1.data?.["nextOffset"];
    const page2 =
      typeof nextOffset === "number"
        ? await ctx.mcp.callTool("activity", { limit: 3, offset: nextOffset })
        : null;
    const entries2 = (page2?.data?.["entries"] as ReadonlyArray<Record<string, unknown>>) ?? [];
    const lean = entries1.every(
      (entry) =>
        !("connectionId" in entry) && !("connection" in entry) && entry["dryRun"] !== false,
    );
    const exactMatch = JSON.stringify([...entries1, ...entries2]) === JSON.stringify(entriesAll);
    const noSelfLog = entriesAll.every((entry) => entry["operation"] !== "activity");
    const badCommaFrom = await ctx.mcp.callTool("search", { from: ["a@b.com,c@d.com"] });
    const schemaAlias = ctx.runCli(["schema", "conversation"]);
    return {
      passed:
        !full6.isError &&
        !page1.isError &&
        entries1.length === 3 &&
        lean &&
        typeof nextOffset === "number" &&
        page2 !== null &&
        !page2.isError &&
        entries2.length === 3 &&
        exactMatch &&
        noSelfLog &&
        badCommaFrom.isError &&
        schemaAlias.status === 0 &&
        schemaAlias.stdout.includes('"conversations"'),
      detail: `entries omit connectionId/connection/dryRun:false, page1+page2 === limit:6 exact match via nextOffset=${String(nextOffset)}`,
    };
  });

  return { firstAccountId, listRows };
}

async function runCliReadChecks(ctx: BenchContext): Promise<string> {
  const cliOverview = ctx.runCli(["overview", "--mailboxes", "roles", "--json"]);
  ctx.recordMetric("cli.overviewMs", Number(cliOverview.durationMs.toFixed(1)), "ms", 250);

  await ctx.runCheck("cli.unsubscribeAvailableText", async () => {
    const found = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "to keep your rate", "--json"]);
    const handle = found.conversations[0]?.handle;
    if (handle === undefined) throw new Error("No conversation matched 'to keep your rate'");
    const renewText = ctx.runCli(["conversation", handle]);
    return {
      passed:
        renewText.status === 0 &&
        renewText.stdout.includes("unsubscribe: available") &&
        !renewText.stdout.includes("unsubscribe: none"),
      detail: "conversations offering unsubscribe render `unsubscribe: available` in text mode",
    };
  });

  await ctx.runCheck("cli.singleLineListNoBidi", async () => {
    const listText = ctx.runCli(["list", "--limit", "40"]);
    const lines = listText.stdout.split("\n").filter((line) => line.trim() !== "");
    const rows = lines.filter(
      (line) => !line.startsWith("conversations:") && !line.startsWith("cursor:"),
    );
    const allSingleLine = rows.every((line) => line.startsWith("  - "));
    return {
      passed: listText.status === 0 && allSingleLine && !BIDI_PATTERN.test(listText.stdout),
      detail: `${rows.length} rows all single-line, zero raw bidi overrides`,
    };
  });

  const leaseSearch = ctx.runCli(["search", "Lease renewal for March", "--json"]);
  let leaseHandle = "";
  if (leaseSearch.status === 0) {
    try {
      const parsed = JSON.parse(leaseSearch.stdout) as {
        readonly conversations?: ReadonlyArray<{ readonly handle: string }>;
      };
      leaseHandle = parsed.conversations?.[0]?.handle ?? "";
    } catch {
      leaseHandle = "";
    }
  }

  await ctx.runCheck("cli.truncationFooterAndStitch", async () => {
    if (leaseHandle === "") throw new Error("Lease conversation not found");
    const truncText = ctx.runCli([
      "conversation",
      leaseHandle,
      "--latest-only",
      "--max-chars",
      "150",
    ]);
    const truncJson = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{
          readonly handle: string;
          readonly content: { readonly text: string; readonly totalChars: number };
        }>;
      }>;
    }>(["conversations", leaseHandle, "--latest-only", "--max-chars", "150", "--json"]);
    const msg = truncJson.conversations[0]?.messages[0];
    if (msg === undefined) throw new Error("No message returned for lease conversation");
    const midText = ctx.runCli(["message", msg.handle, "--offset", "100", "--max-chars", "150"]);
    const restJson = ctx.runCliJson<{ readonly content: { readonly text: string } }>([
      "message",
      msg.handle,
      "--offset",
      "150",
      "--json",
    ]);
    const fullJson = ctx.runCliJson<{ readonly content: { readonly text: string } }>([
      "message",
      msg.handle,
      "--json",
    ]);
    const stitched = `${msg.content.text}${restJson.content.text}`;
    return {
      passed:
        truncText.stdout.includes(`showing 150 of ${msg.content.totalChars} characters`) &&
        midText.stdout.includes(`showing chars 101-250 of ${msg.content.totalChars}`) &&
        stitched === fullJson.content.text,
      detail: `150 + ${restJson.content.text.length} === ${fullJson.content.text.length} chars exact match, offset range 101-250`,
    };
  });

  await ctx.runCheck("cli.attachmentSecurity", async () => {
    const stmt = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "Your account statement", "--json"]);
    const stmtHandle = stmt.conversations[0]?.handle;
    if (stmtHandle === undefined) throw new Error("Statement conversation not found");
    const conv = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{
          readonly attachments: ReadonlyArray<{ readonly handle: string; readonly name: string }>;
        }>;
      }>;
    }>(["conversations", stmtHandle, "--json"]);
    const atts = conv.conversations[0]?.messages[0]?.attachments ?? [];
    const traversal = atts.find((a) => a.name.includes("LaunchAgents"));
    const bidi = atts.find((a) => BIDI_PATTERN.test(a.name));
    if (traversal === undefined || bidi === undefined) {
      throw new Error("Expected traversal and bidi test attachments");
    }
    const savedTrav = ctx.runCliJson<{ readonly path: string }>([
      "attachment",
      traversal.handle,
      "--json",
    ]);
    const savedBidi = ctx.runCliJson<{ readonly path: string }>([
      "attachment",
      bidi.handle,
      "--json",
    ]);
    const travMode = NodeFS.statSync(savedTrav.path).mode & 0o777;
    const bidiBase = NodePath.basename(savedBidi.path);
    return {
      passed:
        savedTrav.path.startsWith(ctx.tmpHome) &&
        travMode === 0o600 &&
        !BIDI_PATTERN.test(bidiBase) &&
        bidiBase === "invoicefdp.exe",
      detail: `traversal neutralized inside cache (0600), bidi stripped to ${bidiBase}`,
    };
  });

  await ctx.runCheck("cli.nonAsciiSearch", async () => {
    const geo = ctx.runCliJson<{ readonly conversations: ReadonlyArray<unknown> }>([
      "search",
      "RS-განცხადებები",
      "--json",
    ]);
    const emoji = ctx.runCliJson<{ readonly conversations: ReadonlyArray<unknown> }>([
      "search",
      "🎉",
      "--json",
    ]);
    return {
      passed: geo.conversations.length >= 1 && emoji.conversations.length >= 1,
      detail: `Georgian=${geo.conversations.length}, emoji=${emoji.conversations.length}`,
    };
  });

  await ctx.runCheck("cli.htmlForwardedAndSnippets", async () => {
    const htmlHit = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string; readonly snippet?: string }>;
    }>(["search", "USD100", "--json"]);
    const fwdHit = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string; readonly snippet?: string }>;
    }>(["search", "water", "--json"]);
    const invHit = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string; readonly snippet?: string }>;
    }>(["search", "Invoice 2437", "--json"]);
    const fwdHandle = fwdHit.conversations[0]?.handle;
    if (fwdHandle === undefined) throw new Error("Forwarded body search for 'water' returned none");
    const fwdConv = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{ readonly content: { readonly text: string } }>;
      }>;
    }>(["conversations", fwdHandle, "--json"]);
    const fwdText = fwdConv.conversations[0]?.messages[0]?.content.text ?? "";
    const meterHit = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "meter", "--json"]);
    const meterHandle = meterHit.conversations[0]?.handle ?? "";
    const meterConv = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{
          readonly handle: string;
          readonly content: { readonly text: string };
        }>;
      }>;
    }>(["conversations", meterHandle, "--json"]);
    const meterMsg = meterConv.conversations[0]?.messages[0];
    const meterText = meterMsg?.content.text ?? "";
    const meterHtmlFallback =
      meterMsg === undefined
        ? null
        : ctx.runCliJson<{
            readonly content: { readonly text: string; readonly format?: string };
          }>(["message", meterMsg.handle, "--format", "html", "--json"]);
    const paintHit = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "Painting the hallway", "--json"]);
    const paintHandle = paintHit.conversations[0]?.handle ?? "";
    const paintConv = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{ readonly content: { readonly text: string } }>;
      }>;
    }>(["conversations", paintHandle, "--json"]);
    const paintText = paintConv.conversations[0]?.messages[0]?.content.text ?? "";
    const htmlSnippet = htmlHit.conversations[0]?.snippet ?? "";
    const fwdSnippet = fwdHit.conversations[0]?.snippet ?? "";
    const invSnippet = invHit.conversations[0]?.snippet ?? "";
    return {
      passed:
        htmlHit.conversations.length >= 1 &&
        fwdHit.conversations.length >= 1 &&
        htmlSnippet.length > 10 &&
        fwdSnippet.includes("water") &&
        invSnippet.toLowerCase().includes("invoice") &&
        fwdText.includes("water will be off") &&
        meterText.includes("meter will be read") &&
        meterHtmlFallback !== null &&
        meterHtmlFallback.content.text.includes("meter will be read") &&
        meterHtmlFallback.content.format === undefined &&
        paintText.includes("Yes, any colour you like"),
      detail: `HTML + plain-text quoted forward + inline reply bodies all readable, Invoice 2437 snippet="${invSnippet.slice(0, 40)}"`,
    };
  });

  await ctx.runCheck("cli.inviteAttendeesAndRepeat", async () => {
    const syncFound = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "Beacon design sync", "--json"]);
    const syncHandle = syncFound.conversations[0]?.handle;
    if (syncHandle === undefined) throw new Error("Beacon design sync not found");
    const syncConv = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{
          readonly insights?: {
            readonly invite?: {
              readonly repeat?: string;
              readonly attendees?: ReadonlyArray<string>;
            };
          };
        }>;
      }>;
    }>(["conversations", syncHandle, "--json"]);
    const invite = syncConv.conversations[0]?.messages[0]?.insights?.invite;
    const hasRepeat = typeof invite?.repeat === "string" && invite.repeat.length > 0;
    const hasAttendees =
      Array.isArray(invite?.attendees) &&
      invite.attendees.some((a) => a.includes("(pending)") || a.includes("(accepted)"));
    return {
      passed: hasRepeat && hasAttendees,
      detail: `repeat="${invite?.repeat ?? ""}", attendees=${invite?.attendees?.length ?? 0}`,
    };
  });

  return leaseHandle;
}

async function runMutationAndSystemChecks(
  ctx: BenchContext,
  leaseHandle: string,
  listRows: ReadonlyArray<{ readonly handle: string }>,
): Promise<void> {
  await ctx.runCheck("edge.snoozeExplicitOffset", async () => {
    if (leaseHandle === "") throw new Error("Lease conversation not found");
    const tomorrow = new Date(Date.now() + 86_400_000);
    const tomorrowDate = tomorrow.toISOString().slice(0, 10);
    const dateOnly = ctx.runCli([
      "update",
      leaseHandle,
      "--action",
      "snooze",
      "--until",
      tomorrowDate,
      "--json",
    ]);
    const valid = ctx.runCli([
      "update",
      leaseHandle,
      "--action",
      "snooze",
      "--until",
      `${tomorrowDate}T09:00:00+00:00`,
      "--json",
    ]);
    const unsnooze = ctx.runCli(["update", leaseHandle, "--action", "unsnooze", "--json"]);
    const archivedFlagged = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "Weekly digest", "--place", "inbox", "--limit", "5", "--json"]);
    const archivedHandle = archivedFlagged.conversations[0]?.handle ?? "";
    const archivedSnooze = ctx.runCli([
      "update",
      archivedHandle,
      "--action",
      "snooze",
      "--until",
      `${tomorrowDate}T09:00:00+00:00`,
      "--json",
    ]);
    const kebabReplyAll = ctx.runCli([
      "send",
      "reply-all",
      "--conversation",
      leaseHandle,
      "--body",
      "Dry run test",
      "--dry-run",
      "--json",
    ]);
    return {
      passed:
        dateOnly.status === 2 &&
        dateOnly.stderr.includes("timezone offset") &&
        valid.status === 0 &&
        unsnooze.status === 0 &&
        archivedSnooze.status === 8 &&
        archivedSnooze.stdout.includes("archived") &&
        kebabReplyAll.status === 0 &&
        kebabReplyAll.stdout.includes("wouldSend"),
      detail: `date-only rejected (exit 2), archived-flagged snooze exits 8 with reason, reply-all kebab accepted`,
    };
  });

  await ctx.runCheck("cli.sweepAndUndoScale", async () => {
    const found = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "Build 4800 passed on main", "--json"]);
    const buildHandle = found.conversations[0]?.handle;
    if (buildHandle === undefined) throw new Error("Build conversation not found");
    const started = performance.now();
    const sweepRes = ctx.runCliJson<{ readonly changed: number; readonly undo: string | null }>([
      "sweep",
      buildHandle,
      "--json",
    ]);
    if (sweepRes.undo === null) throw new Error("Sweep did not return an undo id");
    const undoRes = ctx.runCliJson<{ readonly changed: number }>(["undo", sweepRes.undo, "--json"]);
    const sweepUndoMs = Number((performance.now() - started).toFixed(1));
    ctx.recordMetric("cli.sweepAndUndo1200Ms", sweepUndoMs, "ms", 5_000);
    return {
      passed: sweepRes.changed >= 1000 && undoRes.changed === sweepRes.changed,
      detail: `swept ${sweepRes.changed} and restored ${undoRes.changed} in ${sweepUndoMs} ms`,
    };
  });

  await ctx.runCheck("cli.stdinBatchPipeAndUndo", async () => {
    const stdinHandles = listRows.slice(0, 3).map((r) => r.handle);
    const batchFlag = ctx.runCliJson<{ readonly changed: number; readonly undo: string | null }>(
      ["update", "-", "--action", "flag", "--json"],
      `${stdinHandles.join("\n")}\n`,
    );
    const batchUndo =
      batchFlag.undo === null
        ? { changed: 0 }
        : ctx.runCliJson<{ readonly changed: number }>(["undo", batchFlag.undo, "--json"]);
    return {
      passed: batchFlag.changed >= 1 && batchUndo.changed === batchFlag.changed,
      detail: `piped ${stdinHandles.length} handles, flagged ${batchFlag.changed}, undone ${batchUndo.changed}`,
    };
  });

  await ctx.runCheck("edge.idempotencyDedupAndConflict", async () => {
    const sendArgs = [
      "send",
      "new",
      "--from",
      "alex.rivera@example.com",
      "--to",
      "lena.fischer@fastpost.example",
      "--subject",
      "Bench idempotency",
      "--body",
      "Hello Lena",
      "--idempotency-key",
      "bench-key-1",
      "--json",
    ];
    const send1 = ctx.runCliJson<{ readonly send: string }>(sendArgs);
    const send2 = ctx.runCliJson<{ readonly send: string }>(sendArgs);
    const conflict = ctx.runCli([
      "send",
      "new",
      "--from",
      "alex.rivera@example.com",
      "--to",
      "marco@bianchi.example",
      "--subject",
      "Different message",
      "--body",
      "Different body",
      "--idempotency-key",
      "bench-key-1",
      "--json",
    ]);
    const replyArgs = [
      "send",
      "reply",
      "--conversation",
      leaseHandle,
      "--body",
      "Signing Friday.",
      "--idempotency-key",
      "bench-reply-key-1",
      "--json",
    ];
    const blankKey = ctx.runCli([
      "send",
      "new",
      "--from",
      "alex.rivera@example.com",
      "--to",
      "Marco Bianchi <marco@bianchi.example>",
      "--subject",
      "Blank key",
      "--body",
      "Hi",
      "--idempotency-key",
      "   ",
      "--dry-run",
      "--json",
    ]);
    const displayAddrDryRun = ctx.runCliJson<{
      readonly state: string;
      readonly to: ReadonlyArray<string>;
    }>([
      "send",
      "new",
      "--from",
      "Alex Rivera <alex.rivera@example.com>",
      "--to",
      "Marco Bianchi <marco@bianchi.example>",
      "--subject",
      "Display name recipient",
      "--body",
      "Hi Marco",
      "--dry-run",
      "--json",
    ]);
    const reply1 = ctx.runCliJson<{ readonly send: string }>(replyArgs);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const reply2 = ctx.runCliJson<{ readonly send: string }>(replyArgs);
    return {
      passed:
        send1.send === send2.send &&
        conflict.status === 2 &&
        conflict.stderr.includes("different message") &&
        blankKey.status === 2 &&
        blankKey.stderr.includes("cannot be blank") &&
        displayAddrDryRun.state === "wouldSend" &&
        displayAddrDryRun.to.some((entry) => entry.includes("marco@bianchi.example")) &&
        reply2.send === reply1.send,
      detail: `new & reply retries deduplicated (${send1.send}, ${reply1.send}), mismatched/blank keys rejected, "Name <addr>" accepted`,
    };
  });

  await ctx.runCheck("cli.polishPeopleThemeAndUnsubscribe", async () => {
    const peopleJson = ctx.runCliJson<{
      readonly people: ReadonlyArray<{ readonly person: string }>;
    }>(["people", "a", "--json"]);
    const peopleDomain = ctx.runCliJson<{
      readonly people: ReadonlyArray<{ readonly person: string }>;
    }>(["people", "fastpost.example", "--json"]);
    const peopleAtDomain = ctx.runCliJson<{
      readonly people: ReadonlyArray<{ readonly person: string }>;
    }>(["people", "@fastpost.example", "--json"]);
    const peopleText = ctx.runCli(["people", "lena"]);
    const noUnknownPerson =
      peopleJson.people.every((p) => p.person.includes("@")) &&
      peopleDomain.people.some((p) => p.person.includes("fastpost.example")) &&
      peopleAtDomain.people.some((p) => p.person.includes("fastpost.example"));
    const themeText = ctx.runCli(["theme", "get", "--theme", "grove"]);
    const badThemePath = NodePath.join(ctx.tmpHome, "bad-theme.json");
    const badThemeJson = JSON.stringify({
      name: "Evil",
      appearance: "dark",
      canvas: "#000000",
      accent: "#ffffff",
      css: "@import url(https://evil.example/x.css);",
    });
    NodeFS.writeFileSync(badThemePath, badThemeJson);
    const badThemePathRes = ctx.runCli([
      "theme",
      "publish",
      "--theme",
      "evil-bench",
      "--path",
      badThemePath,
    ]);
    const badThemeFileRes = ctx.runCli([
      "theme",
      "publish",
      "--theme",
      "evil-bench",
      "--file",
      badThemeJson,
    ]);
    const badSchemaThemeRes = ctx.runCli([
      "theme",
      "publish",
      "--theme",
      "bad-schema-bench",
      "--file",
      '{"nope":true}',
    ]);
    const pathPassedToFileRes = ctx.runCli([
      "theme",
      "publish",
      "--theme",
      "path-in-file-bench",
      "--file",
      badThemePath,
    ]);
    const stdinBodyDryRun = ctx.runCliJson<{ readonly text: string }>(
      ["send", "reply", "--conversation", leaseHandle, "--body", "-", "--dry-run", "--json"],
      "Clean stdin body\n",
    );
    const maildustThemeText = ctx.runCli(["theme", "get", "--theme", "maildust"]);
    const cliUpdateBadHandle = ctx.runCli(["update", "not-a-handle", "--action", "read"]);
    const blockRes = ctx.runCliJson<{ readonly undo: string | null }>([
      "block",
      leaseHandle,
      "--json",
    ]);
    const undoBlockRes =
      blockRes.undo === null
        ? null
        : ctx.runCliJson<{ readonly changed: number; readonly messages?: number }>([
            "undo",
            blockRes.undo,
            "--json",
          ]);
    const overviewAlias = ctx.runCli(["overview", "--account", "acct-personal", "--json"]);
    const pageNews = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{ readonly handle: string }>;
    }>(["search", "utilities.example", "--json"]);
    const pageHandle = pageNews.conversations[0]?.handle;
    const unsubDry =
      pageHandle === undefined
        ? null
        : ctx.runCliJson<{ readonly outcome: string; readonly url?: string }>([
            "unsubscribe",
            pageHandle,
            "--dry-run",
            "--json",
          ]);
    const leaseMsgs = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly accountId?: string;
        readonly messages: ReadonlyArray<{ readonly handle: string; readonly at: string }>;
      }>;
    }>(["conversations", leaseHandle, "--latest-only", "--json"]);
    const msgHandle = leaseMsgs.conversations[0]?.messages[0]?.handle ?? "";
    const pastEnd = ctx.runCli(["message", msgHandle, "--offset", "999999"]);
    const badUndo = ctx.runCli(["undo", "not-a-handle"]);
    const overviewHelp = ctx.runCli(["overview", "--help"]);
    const missingThemeChoose = await ctx.mcp.callTool("theme", {
      action: "choose",
      theme: "no-such-theme-xyz",
    });
    const missingThemeRemove = await ctx.mcp.callTool("theme", {
      action: "remove",
      theme: "no-such-theme-xyz",
    });
    const ovAll = await ctx.mcp.callTool("overview", { mailboxes: "all" });
    const allAccts =
      (ovAll.data?.["accounts"] as ReadonlyArray<{
        readonly id: string;
        readonly mailboxes?: ReadonlyArray<{ readonly handle: string }>;
      }>) ?? [];
    const leaseAcctId = leaseMsgs.conversations[0]?.accountId ?? "";
    const otherMailbox = allAccts.find(
      (acct) => acct.id !== leaseAcctId && (acct.mailboxes?.length ?? 0) > 0,
    )?.mailboxes?.[0]?.handle;
    if (otherMailbox === undefined) {
      throw new Error("No mailbox in another account in fixture");
    }
    const crossAcctMove = await ctx.mcp.callTool("update", {
      conversations: [leaseHandle],
      action: "move",
      mailbox: otherMailbox,
    });
    const crossAcctMoveDry = await ctx.mcp.callTool("update", {
      conversations: [leaseHandle],
      action: "move",
      mailbox: otherMailbox,
      dryRun: true,
    });
    const extraUntilOnRead = await ctx.mcp.callTool("update", {
      conversations: [leaseHandle],
      action: "read",
      until: "2026-12-20T00:00:00Z",
    });
    const extraMailboxOnRead = await ctx.mcp.callTool("update", {
      conversations: [leaseHandle],
      action: "read",
      mailbox: otherMailbox,
    });
    const sentList = await ctx.mcp.callTool("list", { place: "sent", limit: 5 });
    const sentRows =
      (sentList.data?.["conversations"] as ReadonlyArray<{ readonly snippet?: string }>) ?? [];
    const sentSnippetsClean =
      sentRows.length > 0 &&
      sentRows.every(
        (row) => !(row.snippet ?? "").includes("\n") && !(row.snippet ?? "").includes("wrote:"),
      );
    return {
      passed:
        noUnknownPerson &&
        peopleText.status === 0 &&
        peopleText.stdout.includes("lastSentAt") &&
        themeText.status === 0 &&
        !themeText.stdout.includes("text:\n      | oklch") &&
        maildustThemeText.status === 0 &&
        maildustThemeText.stdout.includes("light: {}") &&
        badThemePathRes.status === 2 &&
        badThemePathRes.stderr.includes("is not a theme Maildust can use") &&
        !badThemePathRes.stderr.includes("@import") &&
        badThemeFileRes.status === 2 &&
        badThemeFileRes.stderr.includes("@import") &&
        badSchemaThemeRes.status === 2 &&
        badSchemaThemeRes.stderr.includes('at ["name"].') &&
        pathPassedToFileRes.status === 2 &&
        pathPassedToFileRes.stderr.includes("via path instead of file") &&
        stdinBodyDryRun.text.startsWith("Clean stdin body\n\n") &&
        !stdinBodyDryRun.text.startsWith("Clean stdin body\n\n\n") &&
        missingThemeChoose.isError &&
        missingThemeChoose.text.startsWith("notFound:") &&
        missingThemeRemove.isError &&
        missingThemeRemove.text.startsWith("notFound:") &&
        badUndo.status === 2 &&
        badUndo.stderr.startsWith("invalid:") &&
        overviewHelp.stdout.includes("Alias: --account") &&
        crossAcctMove.isError &&
        crossAcctMove.text.startsWith("invalid:") &&
        crossAcctMoveDry.isError &&
        crossAcctMoveDry.text.startsWith("invalid:") &&
        extraUntilOnRead.isError &&
        extraUntilOnRead.text.includes("until only applies to snooze") &&
        extraMailboxOnRead.isError &&
        extraMailboxOnRead.text.includes("mailbox only applies to move") &&
        sentSnippetsClean &&
        cliUpdateBadHandle.status === 2 &&
        cliUpdateBadHandle.stderr.startsWith("invalid:") &&
        undoBlockRes?.changed === 1 &&
        undoBlockRes.messages === undefined &&
        overviewAlias.status === 0 &&
        unsubDry?.outcome === "needsOwner" &&
        typeof unsubDry.url === "string" &&
        pastEnd.status === 0 &&
        pastEnd.stdout.includes("end of body"),
      detail:
        "people, theme (colors.text, light:{}, notFound on missing themes, --path/--file), bad undo exit 2, cross-account move invalid, overview --account help & past-end offset ok",
    };
  });

  await ctx.runCheck("mcp.waitLiveWakeup", async () => {
    const coldWait = await ctx.mcp.callTool("wait", { seconds: 1 });
    const mark = String(coldWait.data?.["mark"] ?? "");
    const started = performance.now();
    const pendingWait = ctx.mcp.callTool("wait", { after: mark, seconds: 5 });
    await ctx.mcp.callTool("update", { conversations: [leaseHandle], action: "unread" });
    const woke = await pendingWait;
    const wakeupMs = Number((performance.now() - started).toFixed(1));
    ctx.recordMetric("mcp.waitWakeupMs", wakeupMs, "ms", 1_500);
    const changeCount = ((woke.data?.["changes"] as ReadonlyArray<unknown>) ?? []).length;
    const nextMark = String(woke.data?.["mark"] ?? "");
    const leaseLatestBeforeSnooze = ctx.runCliJson<{
      readonly conversations: ReadonlyArray<{
        readonly messages: ReadonlyArray<{ readonly at: string }>;
      }>;
    }>(["conversations", leaseHandle, "--latest-only", "--json"]);
    const expectedLatestAt = leaseLatestBeforeSnooze.conversations[0]?.messages[0]?.at ?? "";
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const pendingSnoozeWait = ctx.mcp.callTool("wait", { after: nextMark, seconds: 5 });
    const snoozed = await ctx.mcp.callTool("update", {
      conversations: [leaseHandle],
      action: "snooze",
      until: `${tomorrow}T09:00:00+00:00`,
    });
    const snoozeWoke = await pendingSnoozeWait;
    const snoozeMark = String(snoozeWoke.data?.["mark"] ?? "");
    const pendingReplyWait = ctx.mcp.callTool("wait", { after: snoozeMark, seconds: 5 });
    await ctx.mcp.callTool("send", {
      kind: "reply",
      conversation: leaseHandle,
      body: "Follow-up while snoozed",
      idempotencyKey: "bench-snooze-reply-1",
    });
    const replyWoke = await pendingReplyWait;
    const snoozeUndo = snoozed.data?.["undo"];
    if (typeof snoozeUndo === "string") {
      await ctx.mcp.callTool("undo", { undo: snoozeUndo });
    }
    const snoozeChanges =
      (snoozeWoke.data?.["changes"] as ReadonlyArray<{
        readonly at?: string;
        readonly snooze?: string;
      }>) ?? [];
    const replyChanges =
      (replyWoke.data?.["changes"] as ReadonlyArray<{ readonly snooze?: string }>) ?? [];
    const hasSnoozeStatus = snoozeChanges.some(
      (change) =>
        typeof change.snooze === "string" &&
        change.snooze.startsWith("until ") &&
        change.at === expectedLatestAt,
    );
    const replyHasSnoozeStatus = replyChanges.some(
      (change) => typeof change.snooze === "string" && change.snooze.startsWith("until "),
    );
    return {
      passed:
        !woke.isError &&
        woke.data?.["timedOut"] !== true &&
        changeCount >= 1 &&
        !snoozeWoke.isError &&
        hasSnoozeStatus &&
        !replyWoke.isError &&
        replyHasSnoozeStatus,
      detail: `woke in ${wakeupMs} ms with ${changeCount} change(s), multi-message snooze wakeup reported newest msg (${expectedLatestAt}) + snooze status`,
    };
  });

  await ctx.runCheck("mcp.queuedDraftWhenHeadless", async () => {
    const queuedReply = await ctx.mcp.callTool("draft", {
      kind: "reply",
      conversation: leaseHandle,
      body: "Queued reply while Maildust is closed.",
    });
    const queuedNew = ctx.runCliJson<{ readonly outcome: string; readonly detail: string }>([
      "draft",
      "new",
      "--to",
      "alex@example.com",
      "--subject",
      "Queued note",
      "--body",
      "Saved for review in Inbox.",
      "--json",
    ]);
    return {
      passed:
        !queuedReply.isError &&
        queuedReply.data?.["outcome"] === "queued" &&
        queuedNew.outcome === "queued",
      detail: "headless MCP reply draft and CLI new draft both queue cleanly when window is closed",
    };
  });

  await ctx.runCheck("cli.doctorRedacted", async () => {
    const doctorRes = ctx.runCli(["doctor", "--json"]);
    return {
      passed:
        doctorRes.status === 0 &&
        !doctorRes.stdout.includes("Agent Bench Secret Name") &&
        !doctorRes.stdout.includes("@") &&
        doctorRes.stdout.includes('"version": "V10"'),
      detail:
        "doctor reports V10 store and live summary with zero connection name or email address leaks",
    };
  });

  await ctx.runCheck("cli.initMcpClients", async () => {
    const claudePath = NodePath.join(
      ctx.tmpHome,
      "Library/Application Support/Claude/claude_desktop_config.json",
    );
    const claudeCodePath = NodePath.join(ctx.tmpHome, ".claude.json");
    const cursorPath = NodePath.join(ctx.tmpHome, ".cursor/mcp.json");
    const codexPath = NodePath.join(ctx.tmpHome, ".codex/config.toml");
    const dotfilesDir = NodePath.join(ctx.tmpHome, "dotfiles");
    const claudeCodeTarget = NodePath.join(dotfilesDir, "claude.json");
    const codexTarget = NodePath.join(dotfilesDir, "codex.toml");
    const tokenPath = NodePath.join(ctx.tmpHome, ".config/maildust/token");

    NodeFS.mkdirSync(NodePath.dirname(claudePath), { recursive: true });
    NodeFS.writeFileSync(
      claudePath,
      JSON.stringify({ theme: "dark", mcpServers: { existing: { command: "foo", args: [] } } }),
    );
    NodeFS.mkdirSync(dotfilesDir, { recursive: true });
    NodeFS.writeFileSync(claudeCodeTarget, JSON.stringify({ theme: "auto" }));
    NodeFS.symlinkSync(claudeCodeTarget, claudeCodePath);
    NodeFS.mkdirSync(NodePath.dirname(codexPath), { recursive: true });
    NodeFS.writeFileSync(
      codexTarget,
      'model = "gpt-5"\n\n[mcp_servers.maildust]\ncommand = "/old"\nargs = ["mcp"]\n\n[mcp_servers.other]\ncommand = "other"\nargs = []\n',
    );
    NodeFS.symlinkSync(codexTarget, codexPath);

    const first = ctx.runCliJson<{ readonly clients?: ReadonlyArray<{ readonly client: string }> }>(
      ["init", "--claude", "--claude-code", "--cursor", "--codex", "--json"],
    );
    const second = ctx.runCliJson<{
      readonly clients?: ReadonlyArray<{ readonly client: string }>;
    }>(["init", "--client", "claude,codex", "--json"]);
    const badClient = ctx.runCli(["init", "--client", "unknown-app"]);
    const badRevoke = ctx.runCli(["init", "--revoke", "--claude"]);

    const claudeJson = JSON.parse(NodeFS.readFileSync(claudePath, "utf8")) as {
      readonly theme?: string;
      readonly mcpServers?: Record<
        string,
        { readonly command?: string; readonly args?: ReadonlyArray<string> }
      >;
    };
    const claudeCodeJson = JSON.parse(NodeFS.readFileSync(claudeCodeTarget, "utf8")) as {
      readonly theme?: string;
      readonly mcpServers?: Record<string, { readonly args?: ReadonlyArray<string> }>;
    };
    const cursorJson = JSON.parse(NodeFS.readFileSync(cursorPath, "utf8")) as {
      readonly mcpServers?: Record<string, { readonly args?: ReadonlyArray<string> }>;
    };
    const codexToml = NodeFS.readFileSync(codexTarget, "utf8");
    const maildustHeaderCount = (codexToml.match(/^\[mcp_servers\.maildust\]$/gm) ?? []).length;
    const symlinksPreserved =
      NodeFS.lstatSync(claudeCodePath).isSymbolicLink() &&
      NodeFS.lstatSync(codexPath).isSymbolicLink();
    const blankLineBeforeOther = codexToml.includes('args = ["mcp"]\n\n[mcp_servers.other]');

    const tokenBeforeBadForce = NodeFS.readFileSync(tokenPath, "utf8");
    const claudeCodeBeforeBadForce = NodeFS.readFileSync(claudeCodeTarget, "utf8");
    NodeFS.writeFileSync(cursorPath, "{corrupt json");
    const badForce = ctx.runCli(["init", "--force", "--claude-code", "--cursor"]);
    const tokenUnchangedOnBadForce = NodeFS.readFileSync(tokenPath, "utf8") === tokenBeforeBadForce;
    const claudeCodeUnchangedOnBadForce =
      NodeFS.readFileSync(claudeCodeTarget, "utf8") === claudeCodeBeforeBadForce;

    NodeFS.writeFileSync(
      codexTarget,
      '[mcp_servers]\nmaildust = { command = "old", args = ["mcp"] }\n',
    );
    const badInlineToml = ctx.runCli(["init", "--codex"]);
    const inlineTomlUntouched =
      NodeFS.readFileSync(codexTarget, "utf8") ===
      '[mcp_servers]\nmaildust = { command = "old", args = ["mcp"] }\n';

    const passed =
      (first.clients?.length ?? 0) === 4 &&
      (second.clients?.length ?? 0) === 2 &&
      badClient.status === 2 &&
      badRevoke.status === 2 &&
      symlinksPreserved &&
      blankLineBeforeOther &&
      claudeJson.theme === "dark" &&
      claudeJson.mcpServers?.["existing"]?.command === "foo" &&
      claudeJson.mcpServers?.["maildust"]?.args?.[0] === "mcp" &&
      claudeCodeJson.theme === "auto" &&
      claudeCodeJson.mcpServers?.["maildust"]?.args?.[0] === "mcp" &&
      cursorJson.mcpServers?.["maildust"]?.args?.[0] === "mcp" &&
      codexToml.includes('model = "gpt-5"') &&
      codexToml.includes("[mcp_servers.other]") &&
      codexToml.includes('args = ["mcp"]') &&
      !codexToml.includes('command = "/old"') &&
      maildustHeaderCount === 1 &&
      badForce.status === 8 &&
      badForce.stderr.includes("not valid JSON") &&
      tokenUnchangedOnBadForce &&
      claudeCodeUnchangedOnBadForce &&
      badInlineToml.status === 8 &&
      badInlineToml.stderr.includes("inline or dotted key") &&
      inlineTomlUntouched;

    return {
      passed,
      detail: `clients=${first.clients?.length ?? 0}, symlinks=${symlinksPreserved}, badForceAtomic=${tokenUnchangedOnBadForce && claudeCodeUnchangedOnBadForce}, inlineTomlRejected=${badInlineToml.status === 8}`,
    };
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const jsonMode = argv.includes("--json");
  const skipBuild = argv.includes("--no-build");
  const repoRoot = NodePath.resolve(
    parseArgValue(argv, "--root") ?? NodePath.resolve(import.meta.dirname, "../../.."),
  );
  const { serverBin, cliBin } = ensureBuilt(repoRoot, skipBuild);

  const tmpHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maildust-agent-bench-"));
  const appSupport = NodePath.join(tmpHome, "Library/Application Support/Maildust");
  const cfgDir = NodePath.join(tmpHome, ".config/maildust");
  NodeFS.mkdirSync(appSupport, { recursive: true });
  NodeFS.mkdirSync(cfgDir, { recursive: true });
  NodeFS.mkdirSync(NodePath.join(tmpHome, "Library/Mail/V10/MailData"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(tmpHome, "Library/Mail/V10/MailData/Envelope Index"), "");

  const token = `mdc_bench_${NodeCrypto.randomBytes(12).toString("hex")}`;
  const tokenHash = NodeCrypto.createHash("sha256").update(token).digest("hex");
  NodeFS.writeFileSync(NodePath.join(cfgDir, "token"), `${token}\n`, { mode: 0o600 });
  NodeFS.writeFileSync(
    NodePath.join(appSupport, "local-connections-sample.json"),
    JSON.stringify({
      connections: [
        {
          id: "conn-bench",
          name: "Agent Bench Secret Name",
          accountIds: [],
          allAccounts: true,
          groups: ["read", "organise", "draft", "send", "appearance"],
          sendTo: "anyone",
          createdAt: new Date().toISOString(),
          tokenHash,
        },
      ],
    }),
  );

  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmpHome, MAILDUST_MODE: "fake" };
  const server = NodeChildProcess.spawn(
    process.execPath,
    [serverBin, "--owner", "helper", "--auto-port", "--idle-exit-seconds", "0"],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );

  const runCli = (args: ReadonlyArray<string>, stdin?: string): CliRun => {
    const started = performance.now();
    const res = NodeChildProcess.spawnSync(cliBin, args, {
      env,
      encoding: "utf8",
      ...(stdin === undefined ? {} : { input: stdin }),
    });
    return {
      status: res.status ?? 1,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: performance.now() - started,
    };
  };

  const runCliJson = <T>(args: ReadonlyArray<string>, stdin?: string): T => {
    const res = runCli(args, stdin);
    if (res.status !== 0) {
      throw new Error(`maildust ${args.join(" ")} exited ${res.status}: ${res.stderr.trim()}`);
    }
    return JSON.parse(res.stdout) as T;
  };

  const checks: Array<CheckResult> = [];
  const metrics: Array<MetricResult> = [];
  const recordMetric = (id: string, value: number, unit: MetricResult["unit"], budget?: number) => {
    metrics.push(budget === undefined ? { id, value, unit } : { id, value, unit, budget });
  };
  const runCheck = async (
    id: string,
    fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
  ) => {
    try {
      const outcome = await fn();
      checks.push({ id, ...outcome });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      checks.push({ id, passed: false, detail });
    }
  };

  let mcp: McpClient | null = null;
  const startedAll = performance.now();

  try {
    await waitForFile(NodePath.join(appSupport, "local-endpoint-sample.json"), 10_000);
    mcp = new McpClient(cliBin, env);
    const initResponse = await mcp.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "maildust-agent-bench", version: "0.1.0" },
    });
    mcp.notify("notifications/initialized");

    await runCheck("version.matchesDesktop", async () => {
      const desktopPkg = JSON.parse(
        NodeFS.readFileSync(NodePath.join(repoRoot, "apps/desktop/package.json"), "utf8"),
      ) as { readonly version?: string };
      const expected = desktopPkg.version ?? "";
      const cliVersion = runCli(["--version"]);
      const initResult = initResponse.json["result"] as
        | { readonly serverInfo?: { readonly version?: string } }
        | undefined;
      const mcpVersion = initResult?.serverInfo?.version ?? "";
      const passed =
        expected !== "" &&
        cliVersion.status === 0 &&
        cliVersion.stdout.trim() === `maildust v${expected}` &&
        mcpVersion === expected;
      return {
        passed,
        detail: `expected=${expected} cli=${JSON.stringify(cliVersion.stdout.trim())} mcp=${JSON.stringify(mcpVersion)}`,
      };
    });

    const ctx: BenchContext = { tmpHome, mcp, runCli, runCliJson, recordMetric, runCheck };
    const { listRows } = await runMcpChecks(ctx);
    const leaseHandle = await runCliReadChecks(ctx);
    await runMutationAndSystemChecks(ctx, leaseHandle, listRows);

    const totalMs = Number((performance.now() - startedAll).toFixed(0));
    const failedChecks = checks.filter((c) => !c.passed);
    const failedMetrics = metrics.filter((m) => m.budget !== undefined && m.value > m.budget);

    if (jsonMode) {
      console.log(JSON.stringify({ totalMs, metrics, checks }, null, 2));
    } else {
      console.log(`\nMaildust Agent CLI & MCP Benchmark (${(totalMs / 1000).toFixed(1)}s)\n`);
      for (const m of metrics) {
        const budgetText = m.budget === undefined ? "" : ` (budget <= ${m.budget} ${m.unit})`;
        const status = m.budget !== undefined && m.value > m.budget ? "FAIL" : "PASS";
        console.log(
          `  [${status}] ${m.id.padEnd(30)} ${String(m.value).padStart(8)} ${m.unit}${budgetText}`,
        );
      }
      console.log("");
      for (const c of checks) {
        console.log(`  [${c.passed ? "PASS" : "FAIL"}] ${c.id.padEnd(32)} ${c.detail}`);
      }
      console.log(
        `\nSummary: ${checks.length - failedChecks.length}/${checks.length} checks passed, ${metrics.length - failedMetrics.length}/${metrics.length} metric budgets met.`,
      );
    }

    if (failedChecks.length > 0 || failedMetrics.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    mcp?.close();
    server.kill("SIGTERM");
    NodeFS.rmSync(tmpHome, { recursive: true, force: true });
  }
}

await main();
