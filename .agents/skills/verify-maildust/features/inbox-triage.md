# Inbox Triage

## Sub-features
- Unified inbox list with deterministic fake conversations across `acct-personal` (Gmail) and `acct-work` (Exchange).
- Keyboard navigation (`j`/`k` or `ArrowDown`/`ArrowUp`), multi-select (`x`), open (`o`), mark read/unread (`u`), flag/unflag (`s`), snooze (`h`), archive/done (`e`), move (`v`), junk (`!`), and undo (`z`).
- Switching places via the sidebar (`nav[aria-label="Places"]`, `nav[aria-label="Accounts"]`) or `g` prefix chords (`g i` Inbox, `g s` Sent, etc.).

## How to get to it
- Launch with `scripts/launch.mjs` and open `webUrl` (`http://localhost:<webPort>/#token=<token>`).
- Wait for the conversation list (`[aria-label="Conversations"]`) to render rows.

## Driving it
- Focus the list and press `j` / `k` to move focus between conversations; confirm the reader (`[aria-label="Message"]`) updates to the newly focused thread.
- Press `s` to toggle the flag (`[aria-label="Flagged"]` appears/disappears on the row) and `u` to toggle unread state.
- Press `e` to mark done/archive the focused conversation; confirm the row leaves Inbox and focus advances to the next conversation.
- Press `z` immediately after archiving; confirm the conversation returns to Inbox.
- Press `h` to open the snooze picker (`[role="listbox"][aria-label="Snooze until"]`), select an option, and confirm the thread moves out of Inbox into Snoozed.

## Gotchas
- `MAILDUST_FAKE_ARRIVAL_SECONDS=0` is set by `launch.mjs` so synthetic arrivals do not shift list indices mid-test. If testing live arrivals, override `MAILDUST_FAKE_ARRIVAL_SECONDS=2` when launching.
- Keyboard shortcuts are ignored while focus is inside an `<input>`, `<textarea>`, `contentEditable` editor, or an open menu (`[role="menu"]`). Click the list or press `Escape` first.
- Virtualisation (`@legendapp/list`) only mounts visible rows in the DOM; scroll or inspect the server RPC/CLI state to verify off-screen counts.
