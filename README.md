<p align="center">
  <img src="site/public/icon-192.png" width="96" height="96" alt="Maildust icon">
</p>

<h1 align="center">Maildust</h1>

<p align="center">
  <strong>Mail at the speed of a keypress.</strong><br>
  A keyboard-first mail client for macOS, built on the mail Apple Mail already keeps.
</p>

<p align="center">
  <a href="https://github.com/Stoffbergie/maildust/releases/latest"><img src="https://img.shields.io/github/v/release/Stoffbergie/maildust?style=flat-square&label=release&color=3d82f6" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-111111?style=flat-square&logo=apple" alt="macOS on Apple silicon">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://maildust.stoff.dev/download"><strong>Download for macOS</strong></a>
  &nbsp;·&nbsp;
  <a href="https://maildust.stoff.dev">Website</a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build from source</a>
</p>

<br>

<p align="center">
  <img src="site/public/images/main.webp" alt="The Maildust inbox: places and accounts in the sidebar, a list of conversations, and an open message.">
</p>

<br>

Maildust has no accounts of its own. Apple Mail stays signed in and keeps syncing in the background, out of sight. Maildust reads Mail's local store directly, so lists, search and opening a message take milliseconds. Every change goes back through Mail, so your mailbox is always exactly what Mail shows.

|                            | Measured on a store of 116,000 messages |
| -------------------------- | --------------------------------------- |
| Newest fifty conversations | **0.5 ms**                              |
| Search every subject       | **8 ms**                                |
| Read and parse a message   | **0.05 ms**                             |
| Mail accepts a send        | **~0.5 s**                              |

## Features

- **One inbox for every account.** iCloud, Gmail, Exchange and IMAP, unified. Narrow to one account from the sidebar.
- **Keyboard first.** Every action has a single key, and ⌘K finds everything else. No shortcut is printed on screen.
- **Type to reply.** Type a capital letter on a message and the reply opens with it, from the address the mail came to.
- **Undo send.** A message waits five seconds in Maildust's own outbox before anything reaches Mail, so undo is exact.
- **Snooze and settle.** Snooze hides a conversation until it is due without touching the server. Settle is Mail's own archive.
- **Small helpers.** Copy a one-time code, unsubscribe, sweep a sender, or read any message as plain text, each with one key.
- **Never in the way.** Mail runs hidden. It never shows a window or takes focus because of something Maildust did.

## Keys

|            Key            | Action         |     |            Key            | Action          |
| :-----------------------: | -------------- | --- | :-----------------------: | --------------- |
| <kbd>J</kbd> <kbd>K</kbd> | Next, previous |     |       <kbd>R</kbd>        | Reply           |
|       <kbd>E</kbd>        | Settle         |     |       <kbd>A</kbd>        | Reply all       |
|       <kbd>H</kbd>        | Snooze         |     |       <kbd>F</kbd>        | Forward         |
|       <kbd>S</kbd>        | Flag           |     |       <kbd>C</kbd>        | Compose         |
|       <kbd>U</kbd>        | Read or unread |     |       <kbd>Y</kbd>        | Copy code       |
|       <kbd>V</kbd>        | Move           |     |       <kbd>B</kbd>        | Unsubscribe     |
|       <kbd>Z</kbd>        | Undo           |     | <kbd>⌘</kbd> <kbd>K</kbd> | Command palette |

## How it works

```mermaid
flowchart LR
  accounts[("Your mail accounts")] <-- "sync" --> mail["Apple Mail<br/><sub>hidden, in the background</sub>"]
  mail -- "keeps" --> store[("Mail's local store<br/><sub>~/Library/Mail</sub>")]
  store -- "read-only, in milliseconds" --> maildust["Maildust"]
  maildust -- "mark, flag, move, send" --> mail
```

- `apps/server` is a Node server built from [Effect](https://effect.website) services. It reads Mail's SQLite index and message files read-only, watches them for changes, and drives Mail through one long-lived scripting process.
- `apps/web` is the React interface. It renders state and sends commands; every action is optimistic.
- `apps/desktop` is the Electron shell that bundles the server and the interface into `Maildust.app`.
- `packages/contracts` holds the schema-checked RPC contracts between them.

Sending builds the complete message itself, hands it to Mail and lets Mail redirect it from the right account, so formatting, attachments and threading arrive intact.

## Install

1. [Download the latest release](https://maildust.stoff.dev/download) and drag Maildust to Applications.
2. Open it. Maildust is not notarised by Apple yet, so the first time macOS blocks it: go to **System Settings → Privacy & Security** and click **Open Anyway**.
3. Grant **Full Disk Access**, to read the mail Apple Mail keeps, and **Automation**, to let Maildust ask Mail to mark, move and send. Maildust walks you through both.

You need a Mac with Apple silicon and Apple Mail set up with your accounts. Maildust is built and tested on macOS 27.

## Build from source

You need Node 26.13.1 and pnpm 12.

```sh
pnpm install
pnpm dev:desktop:fake   # the app with made-up mail, no permissions needed
pnpm dev:desktop        # the app against your real Apple Mail
pnpm build:desktop      # release/mac-arm64/Maildust.app
```

To release, bump the version in `apps/desktop/package.json` and push a matching `v*` tag. The release workflow builds the app on macOS, packs `Maildust-arm64.dmg` and publishes it with its checksum.

## Privacy

There are no Maildust servers, accounts or analytics. Your mail is read on your Mac, and every change goes to Mail on your Mac. Pictures in messages load from the sender's servers, as in any mail app.

## License

[MIT](LICENSE). Maildust is not affiliated with Apple.
