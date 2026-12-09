# Reading and Search

## Sub-features
- Conversation thread view (`[aria-label="Message"]`) with newest message expanded, sandboxed HTML body iframe (`iframe[title="Message"]`), quoted-text toggle (`[aria-label="Show quoted text"]` / `[aria-label="Hide quoted text"]`), and plain-reading toggle (`t`).
- Attachment list (`[aria-label="Attachments"]`) and inline preview (`[aria-label^="Preview "]`).
- Search input (`[aria-label="Search mail"]`, shortcut `/`), narrowing chips (`[aria-label="Narrow the search"]`), and exiting search (`Escape`).

## How to get to it
- Open `webUrl` from `$STATE`.
- Click any conversation row in `[aria-label="Conversations"]` (or press `j`/`o`) to load its thread in the reader pane.

## Driving it
- Verify the message pane renders subject, sender, and body text inside the message frame without console or uncaught page errors.
- For a conversation with attachments (rows carrying `[aria-label="Has attachments"]`), click the attachment preview button (`[aria-label^="Preview "]`) and confirm the preview opens.
- Press `/` (or click `[aria-label="Search mail"]`), type a query (for example `Atlas` or a sender name visible in the fake inbox), and press `Enter`.
- Confirm the conversation list filters to matching threads; click a filter under `[aria-label="Narrow the search"]` (e.g., unread or attachments) to refine results.
- Press `Escape` to exit search and verify the full inbox returns.

## Gotchas
- Message bodies render inside sandboxed iframes so email HTML cannot reach the app; when reading body text in Playwright/browser-harness, inspect the iframe document rather than only the outer DOM.
- Search runs against the fake store immediately in `fake` mode (no SQLite FTS index build delay).
