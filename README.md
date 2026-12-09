<p align="center">
  <img src="site/public/icon-192.png" width="88" height="88" alt="Maildust icon">
</p>

<h1 align="center">Maildust</h1>

<p align="center">
  <strong>Mail at the speed of a keypress.</strong><br>
  A keyboard-first mail client for macOS, built on the mail Apple Mail already keeps.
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
    <source media="(prefers-color-scheme: light)" srcset="site/public/images/main-light.webp">
    <source media="(prefers-color-scheme: dark)" srcset="site/public/images/main.webp">
    <img src="site/public/images/main.webp" alt="The Maildust inbox: places and accounts in the sidebar, a list of conversations, and an open message.">
  </picture>
</p>

<br>

Maildust has no accounts of its own. Apple Mail stays signed in and keeps syncing in the background, out of sight. Maildust reads Mail's local store directly, so lists, search and opening a message take milliseconds, and barely touches your CPU or battery while sitting open all day. Every change goes back through Mail, so your mailbox stays identical on every device.

## Performance and battery

Measured on an Apple silicon Mac against a real 116,000-message Apple Mail store:

| Metric                                | Measured      | Notes                                         |
| ------------------------------------- | ------------- | --------------------------------------------- |
| Background memory                     | **144 MB**    | 210 MB open; idle hidden windows tear down    |
| Server idle CPU (12 s window)         | **3.6 ms**    | ~0.03% CPU; no duplicate sync engine          |
| Read and parse a message              | **0.05 ms**   | Direct read from Mail's local `.emlx` store   |
| Newest fifty conversations (SQLite)   | **0.5 ms**    | 9.0 ms full unified inbox (100 threads)       |
| Settled / Sent page (100 threads)     | **6.7–13 ms** | Batched summaries and indexed lookups         |
| Search every subject                  | **8 ms**      | Incremental SQLite watcher diffs (4.0 ms CPU) |
| Native Rust MCP pipe (`maildust mcp`) | **1.4 MB**    | 15 ms cold ready, zero Node overhead per call |
| Apple Mail accepts a send             | **~0.5 s**    | After a 5-second local undo window            |

## Features

- **One inbox for every account.** iCloud, Gmail, Exchange and IMAP, unified with flagged mail at the top. Switch to a single account with `Tab` or the sidebar.
- **Start from zero without touching the server.** Set an inbox start timestamp on day one so older mail moves to Settled in Maildust while remaining untouched on your mail server.
- **Keyboard first, quiet by default.** Single-key actions, optimistic updates, no printed shortcuts on screen, and `⌘K` to find every command, place, mailbox or setting.
- **Type to reply with pre-send care.** Type a capital letter on any message to open a reply with the right sending address and greeting. Maildust checks for missing attachments, mismatched greeting names and unusual From addresses before sending.
- **Exact undo send.** Every send waits five seconds in Maildust's own outbox before anything reaches Mail, so `Z` cancels it cleanly.
- **Quick attachments.** Drop files onto the window, or press `⌘⇧S` for your latest screenshot and `⌘⇧D` for your latest download.
- **Snooze and settle.** Snooze hides a thread locally until it is due without touching the server. Settle is Mail's own archive.
- **Daily helpers.** Copy a one-time code (`Y`), open a message's main link (`L`), unsubscribe (`B`), sweep a sender (`W`), read as plain text (`T`), or add inline calendar invites.
- **Themes and appearance.** Neutral dark and light modes, built-in palettes (`Maildust`, `Grove`, `Ocean`, `Ember`), custom fonts, and custom theme JSON/CSS.
- **Never in the way.** Apple Mail runs hidden with no Dock icon and never appears, moves or takes focus because of Maildust.

## Keys

|            Key            | Action             |     |               Key               | Action                            |
| :-----------------------: | ------------------ | --- | :-----------------------------: | --------------------------------- |
| <kbd>J</kbd> <kbd>K</kbd> | Next, previous     |     |          <kbd>R</kbd>           | Reply                             |
|       <kbd>E</kbd>        | Settle             |     |          <kbd>A</kbd>           | Reply all                         |
|       <kbd>H</kbd>        | Snooze             |     |          <kbd>F</kbd>           | Forward                           |
|       <kbd>S</kbd>        | Flag or unflag     |     |          <kbd>C</kbd>           | Compose                           |
|       <kbd>U</kbd>        | Read or unread     |     |          <kbd>Y</kbd>           | Copy one-time code                |
|       <kbd>V</kbd>        | Move to mailbox    |     |          <kbd>L</kbd>           | Open main link                    |
|       <kbd>W</kbd>        | Sweep sender       |     |          <kbd>B</kbd>           | Unsubscribe                       |
|       <kbd>T</kbd>        | Read as plain text |     |          <kbd>/</kbd>           | Search mail                       |
|      <kbd>Tab</kbd>       | Next account       |     |    <kbd>⌘</kbd> <kbd>K</kbd>    | Command palette                   |
|       <kbd>Z</kbd>        | Undo (send too)    |     | <kbd>⌘⇧S</kbd> / <kbd>⌘⇧D</kbd> | Attach latest screenshot/download |

Press `G` then `I`, `Z`, `E`, `D`, `S`, or `J` to jump to Inbox, Snoozed, Settled, Drafts, Sent, or Junk. Open **Keyboard shortcuts** from `⌘K` for the full reference.

## CLI and MCP

Maildust includes a local command-line tool (`maildust`) and a native Rust stdio MCP pipe (`maildust mcp`) so scripts and MCP clients can work with your mail locally without OAuth credentials or broad mailbox access.

1. Run **Install command line tool** from `⌘K` inside Maildust.
2. Create a scoped token (**Connect an agent** in `⌘K`), choosing which accounts it may see and which capability groups it gets: `read`, `organise`, `draft`, `send`, or `appearance` (theme-only, zero mail access).
3. Put the token in `~/.config/maildust/token` (`chmod 600`) or `MAILDUST_ACCESS_TOKEN`.

```sh
maildust overview
maildust list --unread --after 2026-12-01T00:00:00Z
maildust search 'lease renewal'
maildust update c7k2mzq4wde --action settle --dry-run
echo 'Works for me, sending tonight.' | maildust draft reply --conversation c7k2mzq4wde --body -
```

For MCP clients, point stdio at `maildust mcp`:

```json
{
  "mcpServers": {
    "maildust": {
      "command": "/Users/you/.local/bin/maildust",
      "args": ["mcp"],
      "env": {
        "MAILDUST_ACCESS_TOKEN": "mdc_..."
      }
    }
  }
}
```

- Starts Maildust quietly in the background if it is closed, lists only the tools permitted by the connection, and logs every call in **Agent activity**.
- Supports `--dry-run`, undo ids, idempotency keys for `send`, known-correspondent send guards, and `maildust wait --follow` for live mail changes.
- Run `maildust guide` for the full command guide or `maildust theme-guide` for live theming.

## How it works

```mermaid
flowchart LR
  accounts[("Your mail accounts")] <-- "sync" --> mail["Apple Mail<br/><sub>hidden, in the background</sub>"]
  mail -- "keeps" --> store[("Mail's local store<br/><sub>~/Library/Mail</sub>")]
  store -- "read-only, in ms" --> maildust["Maildust"]
  maildust -- "mark, flag, move, send" --> mail
  cli["CLI &amp; MCP<br/><sub>scoped local token</sub>"] <--> maildust
```

- `apps/server` is a Node server built from [Effect](https://effect.website) services. It reads Mail's SQLite WAL index and `.emlx` files read-only, watches them via incremental indexed diffs, hosts the loopback local API/MCP endpoint, and drives Mail through one long-lived scripting worker.
- `apps/web` is the React interface. It renders state, handles themes and keyboard workflows, and sends optimistic commands.
- `apps/desktop` is the Electron shell that bundles the server, web UI, CLI and MCP pipe into `Maildust.app`, tearing down idle hidden windows to keep memory low.
- `apps/cli` is the `maildust` command-line client.
- `apps/mcp-pipe` is the 1.4 MB native Rust stdio-to-loopback MCP bridge.
- `packages/contracts` holds the schema-checked RPC contracts between processes.
- `packages/shared` holds shared pure helpers, themes, sanitisation and pre-send checks.

Sending builds the complete RFC 822 message itself, hands it to Mail and lets Mail redirect it from the right account, so formatting, attachments and threading arrive intact.

## Install

1. [Download the latest release](https://maildust.stoff.dev/download) and drag Maildust to Applications.
2. Open it. Maildust is not notarised by Apple yet, so the first time macOS blocks it: go to **System Settings → Privacy & Security** and click **Open Anyway**.
3. Grant **Full Disk Access**, to read the mail Apple Mail keeps, and **Automation**, to let Maildust ask Mail to mark, move and send. First-run onboarding walks you through both.

You need a Mac with Apple silicon and Apple Mail set up with your accounts. Maildust is built and tested on macOS 27.

## Build from source

You need Node 26.14.0, pnpm 12, and Rust (for `apps/mcp-pipe`).

```sh
pnpm install
pnpm dev:desktop:fake   # the app with sample mail, no permissions needed
pnpm dev:desktop        # the app against your real Apple Mail
pnpm build:desktop      # release/mac-arm64/Maildust.app
```

To release, bump the version in `apps/desktop/package.json` and push a matching `v*` tag. The release workflow builds the app on macOS, packs `Maildust-arm64.dmg` and publishes it with its checksum.

## Privacy

There are no Maildust servers, accounts or analytics. Your mail is read on your Mac, every write goes to Apple Mail on your Mac, and local CLI/MCP connections bind to loopback only. Pictures in messages load from the sender's servers, as in any mail app.

## License

[MIT](LICENSE). Maildust is not affiliated with Apple.
