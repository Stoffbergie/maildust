# Compose and Send

## Sub-features
- New compose (`c` or `Mod+n`), reply (`r`), reply-all (`a`), and forward (`f`).
- Sender identity picker (`[aria-label="Send from"]`), recipient address inputs, subject (`[aria-label="Subject"]`), rich text editor (`[contenteditable="true"][aria-label="Message"]`), and file attachment button (`[aria-label="Attach"]`).
- Fake send pipeline confirmation (appends sent message to the fake Sent mailbox without touching Apple Mail).

## How to get to it
- Open `webUrl` from `$STATE` in fake mode.
- Press `c` to open a new compose sheet, or focus a conversation and press `r` to reply.

## Driving it
- Confirm `[aria-label="Send from"]`, `[aria-label="Subject"]`, and `[contenteditable="true"][aria-label="Message"]` are mounted and editable.
- Enter a recipient (e.g., `qa@example.com`), a unique subject, and a short body in `[contenteditable="true"][aria-label="Message"]`.
- Trigger Send (button or `Cmd/Ctrl+Enter`).
- Confirm the compose sheet closes without error, switch to the Sent place via `nav[aria-label="Places"]`, and confirm the sent conversation appears at the top of Sent (or verify via `maildust list --place sent`).

## Gotchas
- **Safety rule:** only ever drive Send against a `fake` mode server (`launch.mjs` always uses `--fake`). Never trigger send against a `live` server.
- Reply pre-fills recipients and threads onto the focused conversation, keeping the sender identity matched to that conversation's account.
