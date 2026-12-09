# Maildust Critical Flows

Only the core user flows where the product is broken if they fail:

1. [Inbox Triage](inbox-triage.md) — navigating the unified inbox, keyboard selection, flag/read/snooze/archive/undo, and switching places.
2. [Reading and Search](reading-and-search.md) — opening conversations, sandboxed HTML body rendering, attachments, full-text search, and filter chips.
3. [Compose and Send](compose-and-send.md) — composing, replying, picking sender identity, editing body/subject, and sending through the fake pipeline.
4. [Local CLI and MCP](local-cli-and-mcp.md) — scoped Bearer auth, `overview`/`list`/`conversations`/`message` calls, `maildust-link://` resolution, and MCP stdio transport.
