# Maildust

Maildust is a fast desktop mail client for macOS that has no accounts of its own. Apple Mail stays signed in and keeps syncing in the background; Maildust reads Mail's local store directly and drives Mail for every write. The user never signs in to anything.

## What can never be compromised

1. **Speed.** Lists, search and opening a message must feel instant. Reads come from the local store in single-digit milliseconds; keep that budget through the wire and into the UI. Send small payloads, virtualise every list, never block a click on a round trip.
2. **Never interrupt the user.** Apple Mail must never appear, move, or take focus because of something Maildust did. See "Keeping Mail invisible".
3. **Never damage mail.** The Mail store is opened read-only. Every write goes through Mail itself.
4. **It just works, and it helps.** The owner's words: optimise for "it just works" over privacy and caution tooling, and the feeling should be "it helps me". Do the helpful thing by default: load remote images, fonts and styles in mail, pick the right sending address, move to the next conversation, finish a task end to end. No privacy banners, no opt-in bars, no settings that exist only to be cautious, and no confirmation for anything that can be undone. Safety is different from privacy and stays: scripts in mail never run, mail content cannot reach the app, and nothing is sent that the user did not ask to send.

## Architecture

The layout, tooling and patterns deliberately mirror T3 Code. A read-only copy of it lives at `.repos/t3code`. Before writing code in an area, read how T3 Code does it and follow the same pattern. Start with its `AGENTS.md`, then `docs/internals/01_architecture.md`, `02_effect-services.md`, `09_connection-runtime.md`, `10_web-ui.md` and `16_performance-regressions.md`. Never edit or import from `.repos`.

- `packages/contracts` holds Effect Schema wire contracts and the RPC definitions. No runtime logic.
- `packages/shared` holds small runtime helpers shared by server and clients, with subpath exports and no barrel.
- `apps/server` is a Node WebSocket server built from Effect services with thin transport handlers. It owns the Mail store reader, the change watcher, the Mail controller and the send pipeline.
- `apps/web` is the React and Vite UI. It stays dumb: it renders state and sends commands.
- `apps/desktop` is the Electron shell that bundles and starts the server and hosts the web UI.

Use the same tools as T3 Code: pnpm workspaces with a catalog, Vite+ (`vp`), Node 26, TypeScript checked with `effect-tsgo`, oxlint, Effect 4, React 19, TanStack Router, `@effect/atom-react`, Tailwind 4, Base UI and `@legendapp/list`.

Complexity belongs at the adapter boundary. Everything that knows about Apple Mail's file layout, database schema or scripting lives in the server behind service interfaces. Nothing outside those adapters may mention a table name, a file path inside `~/Library/Mail`, or AppleScript.

## How Apple Mail behaves

Everything here was measured on macOS 27.2.1 on 2026-11-30. `spike/` holds the scripts that proved it; treat them as reference behaviour, not as code to ship.

### Reading

- The index is the SQLite database `~/Library/Mail/V10/MailData/Envelope Index`. Open it read-only. It is in WAL mode and Mail writes to it constantly. The `V10` directory name changes between macOS releases, so resolve it at runtime and check the schema on open.
- `apps/server/src/store/mailStoreSchema.ts` is the schema check run on open: the tables and columns the store needs. `addresses.comment` holds the display name.
- A mailbox URL looks like `imap://<account-uuid>/INBOX`, `ews://<account-uuid>/Inbox` or `local://<uuid>/Outbox`, with percent-encoded path segments.
- Gmail keeps every message in `[Gmail]/All Mail` and expresses Inbox, Sent and the rest as rows in `labels`. A Gmail inbox query must go through `labels`.
- The stored subject has its `Re:` or `Fwd:` prefix split off into `subject_prefix`.
- Message bodies are files named `<ROWID>.emlx` under the account folder. A file starts with a line holding the byte length of the RFC 822 message that follows. `<ROWID>.partial.emlx` means the attachments are not downloaded yet; the body is still there.
- Measured speed on a store of 116,000 messages: newest fifty in 0.5 ms, subject search in 8 ms, one body read and parsed in 0.05 ms.
- A message's `ROWID` changes when it moves between mailboxes. Use the RFC `Message-ID` to find it again after a move.
- Mail's sync only runs while the Mail app is running. With Mail quit the store is readable but goes stale.

### Acting on messages

- Mail accepts AppleScript commands addressed as `first message of mailbox "<path>" of account "<name>" whose id is <ROWID>`. Scoping to the exact account and mailbox is what makes it fast: about 140 ms, against two seconds for an unscoped lookup. In mailboxes of 20,000 messages it took 300 to 630 ms.
- Mark read, mark unread, flag, unflag and delete (move to Trash) all worked. Forty of forty read toggles were reflected in the index within a millisecond of the command returning.
- Roughly 110 ms of every command is the cost of starting `osascript`. Keep one long-lived scripting process instead of spawning per command.
- `delete mailbox` is broken on this macOS and always fails.
- Moving a message between ordinary mailboxes with `move <message> to mailbox "<path>" of <account>` works; a move to Trash took 177 ms and the message got a new `ROWID`.
- Archiving a Gmail message cannot be done with one move. Moving it to `[Gmail]/All Mail` leaves its Inbox label in place, `set mailbox of` does nothing, and Mail's scripting dictionary has no archive or label command. Two moves do work: to `[Gmail]/Trash`, then from there to `[Gmail]/All Mail`. The message ends up archived with no Inbox label, in about half a second, but it also loses its other Gmail labels.

### Sending

Sending through Mail's own compose path is unusable: every scripted route wraps the body as a quotation and adds the signature. The route that works:

1. Build the complete RFC 822 message ourselves: headers, text and HTML parts, attachments, and `In-Reply-To` and `References` for replies.
2. Write it into a one-message mbox file at `<Name>.mbox/mbox` and run `import Mail mailbox at (POSIX file "<Name>.mbox")`. Mail imports it into a new local folder `Import/<Name>`, or `Import-<N>/<Name>` when `Import` already exists. Find the real path from the index, never by guessing.
3. Run `redirect <that message> without opening window`, add the `to`, `cc` and `bcc` recipients, set `sender` to the address of the account to send from, and `send`.
4. Delete the imported message. The emptied folder stays behind and cannot be removed without showing Mail's window, so leave it.
5. Once the Sent copy appeared, or the wait for it ended, delete any message in the account's Drafts whose `Resent-Message-ID` is the Message-ID we built. Measured on 2026-12-07: on an Exchange account Mail autosaves the redirect to Drafts about two seconds after the send, as a draft (`X-Apple-Auto-Saved: 1`) with a Message-ID of its own, and never removes it. Both Exchange sends checked left one; none of 36 sends from IMAP accounts had a copy in Drafts.

The copy in the account's Sent mailbox keeps the `Message-ID` we built, which is how a send is confirmed; on Gmail that copy took about 34 seconds to sync back, while Mail accepted the message within a third of a second.

Measured: about half a second per send, sixteen of sixteen delivered intact from a Gmail account and one from an Exchange account. Formatting, attachments up to 3 MB, non-ASCII subjects and file names, cc, bcc and reply threading all survived. Recipients come only from what is added to the redirect, never from the headers of the built message, so the headers and the added recipients must be kept in agreement. Mail re-encodes the message, so it is not byte-identical, and adds `Resent-From` and `Resent-To` headers.

### Keeping Mail invisible

- When Mail is hidden, `redirect` un-hides it and its window reappears. With Mail's viewer window minimised, sends leave it minimised. Before any send, if Mail is hidden or runs with no Dock icon and its viewer window is not minimised, minimise it first; that is invisible while Mail is out of sight.
- If the user has Mail open and visible, leave its windows alone.
- Start Mail quietly, with no Dock icon, through `apps/server/src/engine/quietMail.ts`; the rules are in `DESIGN.md` under "Apple Mail in the background". It falls back to `open -g -j -a Mail`. Never activate it.
- Measured on a stand-in app on macOS 27.2.1: an app started with `_kLSOpenOptionUIElementLaunchKey` runs as an accessory (type `UIElement`, absent from `lsappinfo visibleProcessList`) and cannot be hidden from outside (`NSRunningApplication.hide` returns false). Opening it again normally (`open -a`, or `open -g -j`) turns it back into a foreground app with its Dock icon and sends it a reopen, which shows its window; `-j` hides only an app that `open` launches, so hide the instance afterwards.
- Never use anything that shows a dialog or sheet in Mail. A sheet forces the window on screen.

## Safety rules while developing

Development happens on a Linux machine with no Apple Mail, so run the app there with `pnpm dev:fake`. The live and read-only modes need a Mac with Mail; the owner checks those on the installed app. The rules below protect the real mailbox whenever you are on a machine that has one.

- **Never send email.** Do not run the send pipeline, `redirect`, `send`, or `import Mail mailbox` against the real Mail app. Build it, type-check it, and exercise it against a fake Mail controller. The project owner runs the live send check.
- **Never change real mail.** Do not mark, flag, move or delete real messages. No Apple events to Mail at all from development or verification runs.
- **Never quit, launch, activate, hide or resize Mail**, and never touch Shortcuts or System Settings.
- **Never write inside `~/Library/Mail`.** Open the index read-only. Reading it to verify your work is expected.
- Never print message bodies, subjects or addresses into logs, commits or reports. Report counts and timings.
- Stop every process you start, and only by the PID you captured when you started it. Never kill by name or pattern.
- Install packages only from the public npm registry. No other network services.

## Interface work

The owner's standard for the interface is high, and generic generated-looking UI is rejected on sight. They called a permanent green "Up to date" status dot "slop".

- Follow the Impeccable skill, installed locally at `.claude/skills/impeccable` or `.agents/skills/impeccable` (both are git-ignored). Before editing any interface code, read its `SKILL.md`, the playbook in `reference/` for the task at hand, and `reference/craft-floor.md`. This app is an "Operate" surface.
- `PRODUCT.md` and `DESIGN.md` in the repository root record the product context and the visual system. Read them first, follow them, and update them when the design changes.
- Nothing is on screen without a job. Status appears only when it changes what the user should do: syncing problems, missing permissions, a send in flight. A healthy state is silent.
- Before handing back interface work, run the detector over the source and over every view in a running app, in light and dark: `npx impeccable detect apps/web/src` and `npx impeccable detect http://localhost:<port>`. Fix every finding, or record why one is ignored with `npx impeccable ignores`. Then look at each rendered view and work through the skill's `critique`, `audit` and `polish` playbooks.

## Conventions

- Readability over brevity: clear names, explicit control flow, named options. No dense expressions or premature abstractions.
- No inline or block comments. JSDoc only on critical public APIs.
- Inferred types over annotations.
- Property tests cover pure logic only: `*.test.ts` beside the code, fast-check for inputs, run by `pnpm test`. Add other unit or integration tests only when asked. Prove behaviour by running the real workflow and reporting what you observed.
- Conventional commit messages in plain language, describing the change only.
- When a change adds, alters, or removes user-facing behaviour, shortcuts, CLI/MCP commands, performance characteristics, or UI, check whether `README.md`, `site/index.html`, or `site/src/assets/images/` (copy, screenshots, benchmarks, or FAQ) needs updating to stay current.
- Performance budgets live in `scripts/perf/baseline.json` and run via `pnpm perf:check` (bundles, 116k synthetic SQLite store + query plans + lazy 10 MB PDF MIME + HTML sanitise, and held-key browser navigation). PRs run `checks` and `perf` in `.github/workflows/ci.yml` on the `jog` runner.
- Work in a git worktree, never in the main checkout. Create it in the workspace's `worktrees/` folder as `maildust-<topic>` on a branch named `<topic>`, branched from `main`, and leave it in place when you finish.
- Do not commit plans, notes or scratch files.

## CI runs on Jog

Jobs whose `runs-on` is `jog`, `jog-4vcpu`, `jog-8vcpu`, `jog-16vcpu`, or `jog-32vcpu` run on Jog (`https://usejog.com`), not on GitHub-hosted machines.
Keep them on Jog: never switch a failing job back to `ubuntu-latest` to make it pass.
If a job fails because a tool is missing, add a step that installs it.
Sizes, prices, and preinstalled tools: https://usejog.com/llms.txt
