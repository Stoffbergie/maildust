# Product

<!-- impeccable:product-schema 1 -->

Written from the owner's principles in `AGENTS.md` and their direct decisions while designing the interface they signed off. Lines marked _(inferred)_ were not confirmed by the owner in an interview.

## Platform

web

The web UI ships inside an Electron shell on macOS (inset title bar, window-drag regions). It also runs in a browser against a local server during development.

## Users

One person: the owner, who reads and answers mail from several accounts (Gmail, Exchange, iCloud) on one Mac, all day, at speed. They live on the keyboard and judge the app by how it feels in daily use.

## Product Purpose

Mailbridge is a fast mail client for macOS with no accounts of its own. Apple Mail stays signed in and syncs in the background; Mailbridge reads Mail's local store directly and drives Mail for every write. The user never signs in to anything. Success is mail that feels instant to read, triage and answer, across every account in one place.

## Positioning

It reads the mail Apple Mail already keeps on the Mac, so lists, search and opening a message come from a local database in milliseconds, with nothing uploaded and nothing to sign in to. Writes go through Mail itself, so the mailbox stays exactly what Mail shows.

## Operating Context

- The owner runs the packaged app all day beside their other work. Apple Mail runs hidden in the background and must never appear, move or take focus because of Mailbridge.
- The interaction model is keyboard-first and modelled on a keyboard-driven mail client the owner admires: single-key shortcuts, a command palette, type to reply, undo send, moving on to the next conversation. The model is borrowed; that product's name, look and copy are not. The layout is the owner's own: sidebar, list and message always on screen, with a message always open.
- Places the owner actually uses: Inbox, Snoozed, Settled, Drafts, Sent, and Junk as a quiet sixth, each unified across accounts. The inbox shows only what needs the owner, flagged mail first. Every other mailbox stays reachable through search and move, out of the way.
- The unified inbox across all accounts is the view the app opens on and returns to. Accounts in the sidebar narrow the place on screen to one account.
- No shortcut is printed anywhere. The owner: "Keyboard hints remove that completely." A shortcuts reference opens only from the command palette.

## Capabilities and Constraints

- Reads: conversations by Mail's own conversation ids, search across subject, sender and body narrowed in the store, attachments, remote content loaded by default.
- Writes through Mail: mark read or unread, flag, settle (Mail's archive), trash, move, and send through Mail's redirect path. A send waits in Mailbridge's own outbox for an undo window before anything reaches Mail.
- Engine states the interface must handle: Full Disk Access needed, Mail not running, Automation denied, read-only mode, reconnecting.
- Mailbridge is a working name.
- Snooze is Mailbridge's own state, kept by its server; the mail stays in the inbox on the server and every other device. Reminders are not built.
- The owner's inboxes hold tens of thousands of conversations, so Mailbridge's inbox can start at a saved time, asked once on day one: older mail is treated as settled in Mailbridge (listed under Settled, found by search) while nothing moves on the mail server, the owner's choice in their words: "maybe it has a persistent timestamp stored … for when I installed the app".

## Brand Commitments

- Take the admired client's interaction model, not its identity: never its name, logo, illustrations, copy or exact visual styling.
- The owner rejects generic generated-looking interface on sight; they called a permanent green "Up to date" dot "slop".

## Evidence on Hand

No marketing claims, testimonials or metrics exist. Measured facts in `AGENTS.md` (store speed, send timings) are the only numbers that may be quoted.

## Product Principles

1. **Speed.** Lists, search and opening a message feel instant. Nothing waits on a round trip; every action is optimistic.
2. **Never interrupt.** Apple Mail never appears or takes focus because of Mailbridge.
3. **Never damage mail.** The store is read-only; every write goes through Mail.
4. **It just works, and it helps.** Do the helpful thing by default: the right sender, the next conversation, the cursor where typing goes. No privacy banners, opt-in bars, cautious settings, or confirmations for anything that can be undone.
5. **Nothing on screen without a job.** A healthy state is silent; status appears only when it changes what the user should do.

## Accessibility & Inclusion

Every action is reachable from the keyboard; shortcuts are listed in a reference the user opens from the command palette, never printed in the interface. Text meets WCAG AA contrast in light and dark. _(inferred)_ Motion stays short and respects reduced-motion settings.
