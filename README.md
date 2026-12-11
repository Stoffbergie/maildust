<p align="center">
  <img src="site/public/icon-192.png" width="84" height="84" alt="Maildust icon">
</p>

<h1 align="center">Maildust</h1>

<p align="center">
  <strong>Mail at the speed of a keypress.</strong><br>
  A fast, keyboard-first mail client for macOS, built on Apple Mail's local store.
</p>

<p align="center">
  <a href="https://github.com/Stoffbergie/maildust/releases/latest"><img src="https://img.shields.io/github/v/release/Stoffbergie/maildust?style=flat-square&label=release&color=262626&labelColor=111111" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-262626?style=flat-square&labelColor=111111&logo=apple&logoColor=eeeeee" alt="macOS on Apple silicon">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-262626?style=flat-square&labelColor=111111" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://maildust.stoff.dev/download"><strong>Download for macOS</strong></a>
  &nbsp;·&nbsp;
  <a href="https://maildust.stoff.dev">Website</a>
  &nbsp;·&nbsp;
  <a href="#cli-and-mcp">CLI &amp; MCP</a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build from source</a>
</p>

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="site/src/assets/images/main-light-2320.webp">
    <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/images/main-2320.webp">
    <img src="site/src/assets/images/main-2320.webp" alt="Maildust unified inbox on macOS">
  </picture>
</p>

<br>

Maildust has no accounts or servers of its own. Apple Mail stays signed in and syncs quietly in the background; Maildust reads Mail's local store directly in milliseconds and hands every write back through Mail. Press `⌘K` inside the app for commands, themes, and the shortcuts reference.

| Metric (116,000 messages, Apple silicon)     |               Maildust | Apple Mail |
| -------------------------------------------- | ---------------------: | ---------: |
| Maildust footprint (helper idle / bg / open) |    **0 / 99 / 243 MB** |          — |
| Combined total (+ windowless E-core Mail)    | **104 / 203 / 347 MB** |   1,080 MB |
| Native Rust CLI startup / peak footprint     |    **2.3 ms / 2.9 MB** |          — |
| Standalone CLI & MCP download / helper       |    **1.0 MB / 2.7 MB** |          — |
| Read and parse a message                     |            **0.05 ms** |   1,567 ms |
| Unified inbox (100 threads)                  |             **9.0 ms** |      >15 s |
| Subject search                               |             **8.0 ms** |      >15 s |

## Everyday workflow

- **Automated mail recognition:** Automated senders carry a small corner badge on their avatar (using Apple Mail's `List-Id` signal and conservative sender rules), filter cleanly in Search (`People` / `Automated` chips or `is:people` / `is:automated`), and can be muted with **Notifications: people only** in `⌘K`.
- **Send Later & follow-up reminders:** Schedule mail with `⌘⇧L`, or set a follow-up reminder (`⌘⇧H` in the composer, `H` on sent mail) so a thread comes back to your inbox if nobody replies.
- **Drafts at the top of your inbox:** Active drafts and scheduled sends sit above Flagged in the inbox, including drafts queued via the CLI or MCP while Maildust is closed.
- **Snippets & inline invite RSVP:** Insert or save reusable reply snippets with `⌘;` (or `⌘K → Snippets`), and **Accept**, **Maybe**, or **Decline** calendar invites right on the invite card.
- **Zero-wait triage:** Optimistic updates keep lists and counts instant across Inbox, Snoozed, Settled, and Sent, with 5-second local undo on sends and pre-send checks for missing attachments or wrong recipients.

## Install

Requires a Mac with Apple silicon and Apple Mail set up with your accounts (built and tested on macOS 27).

```sh
brew install stoffbergie/tap/maildust      # desktop app (signed and notarised)
brew install stoffbergie/tap/maildust-cli  # standalone CLI & MCP helper only
```

Or [download the DMG directly](https://maildust.stoff.dev/download) and drag Maildust to Applications.

1. Follow onboarding to grant **Full Disk Access** (read-only mail store) and **Automation** (mark, move, send via Mail).
2. Updates download quietly in the background and install in-app (or next time you quit) without resetting your macOS permissions.

## CLI and MCP

Use `maildust` with the desktop app or completely standalone without Electron:

- **With `Maildust.app`:** run `⌘K → Install command line tool`, then create a scoped token via `⌘K → Connect an agent`.
- **Standalone CLI / MCP only (no desktop app):** run `brew install stoffbergie/tap/maildust-cli` (or download [`maildust-cli-arm64.tar.gz`](https://maildust.stoff.dev/download/cli) and run `./install.sh`). Both install the `2.7 MB` `Maildust Helper.app` (`1.0 MB` archive, requires Node.js `22.13+` in `/opt/homebrew/bin/node`, `/usr/local/bin/node`, or `/opt/local/bin/node`) and link `maildust`. Grant **Full Disk Access** to `Maildust Helper.app`, then run `maildust init` in your terminal.
- **Seamless migration:** `Maildust Helper.app` cold-starts in `579 ms` (`1.4 MB` launcher memory footprint, `0.0%` idle CPU, `0` idle wakeups, no Electron/GPU/renderer) and exits cleanly to `0 MB` after 5 minutes idle. If you later open `Maildust.app`, it takes over the local endpoint automatically with the same tokens and handles; quitting `Maildust.app` falls back to `Maildust Helper.app` transparently.

```sh
maildust init --claude # create local token and register Claude Desktop MCP (also --claude-code, --cursor, --codex)
maildust doctor        # verify bundles, permissions, token health, and runtime
maildust overview
maildust list --unread
maildust search 'lease renewal'
maildust update <handle> --action settle --dry-run
```

The CLI and MCP server expose the same 18 compact tools with dry-run previews, undo by id, and background draft queuing when Maildust is closed.

For MCP clients (`2.9 MB` peak native Rust binary, `2.3 ms` CLI startup; use `/opt/homebrew/bin/maildust` if you installed `maildust-cli` via Homebrew):

```json
{
  "mcpServers": {
    "maildust": {
      "command": "/Users/you/.local/bin/maildust",
      "args": ["mcp"]
    }
  }
}
```

The token is read automatically from `~/.config/maildust/token` (`0600`) or `MAILDUST_ACCESS_TOKEN`. Run `maildust guide` for the full agent reference.

## How it works

```mermaid
flowchart LR
  accounts[("Accounts")] <-- "sync" --> mail["Apple Mail (hidden)"]
  mail --> store[("~/Library/Mail")]
  store -- "read-only" --> maildust["Maildust"]
  maildust -- "writes" --> mail
  cli["CLI &amp; MCP"] <--> maildust
```

- `apps/server`: Effect Node server (read-only SQLite/emlx reader, watcher, local API/MCP, AppleScript worker)
- `apps/web`: React UI
- `apps/desktop`: Electron shell
- `apps/cli`: `maildust` CLI manifest generator and Node fallback
- `apps/mcp-pipe`: Unified native Rust CLI and stdio MCP binary
- `packages/contracts`, `packages/shared`: RPC schemas, themes, shared helpers

## Build from source

Requires Node `26.14.0`, pnpm `12`, and Rust (for `apps/mcp-pipe`).

```sh
pnpm install
pnpm dev:desktop:fake   # sample mail, no permissions needed
pnpm dev:desktop        # against your real Apple Mail
pnpm build:desktop      # release/mac-arm64/Maildust.app
pnpm build:helper       # release/mac-arm64/Maildust Helper.app (standalone CLI/MCP)
```

## Privacy & license

No Maildust servers, accounts, or analytics. Everything stays on your Mac and local CLI/MCP connections bind to loopback only. [MIT](LICENSE). Not affiliated with Apple.
