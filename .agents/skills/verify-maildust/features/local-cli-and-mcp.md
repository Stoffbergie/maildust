# Local CLI and MCP

## Sub-features
- Bearer-authenticated loopback API (`/local/rpc`, `/local/groups`, `/local/mcp`) rejecting browser requests with an `Origin` header (`403`) and bad tokens (`401`).
- CLI commands (`overview`, `list`, `search`, `conversation`, `conversations`, `message`, `activity`) using `MAILDUST_URL` (or automatic `local-endpoint-sample.json` discovery via `HOME` + `MAILDUST_MODE=fake`) and `MAILDUST_ACCESS_TOKEN`.
- MCP stdio server (`apps/mcp-pipe/target/release/maildust-mcp` or `node apps/cli/dist/maildust.mjs mcp`) serving `initialize`, `tools/list`, and `tools/call` scoped to the connection's allowed accounts and action groups.
- Direct `maildust-link://message?...` handle resolution in `message`, `conversation`, and `conversations`.

## How to get to it
- Launch with `scripts/launch.mjs` and read `home`, `localUrl`, `serverPort`, and `accessToken` from `$STATE`.
- Build CLI/MCP artifacts once if not already present (`pnpm --filter @maildust/cli build`, and `cargo build --release --locked --manifest-path apps/mcp-pipe/Cargo.toml` when testing the native pipe).

## Driving it
- Run CLI overview and incremental inbox list (pass `--json` after the subcommand for machine-readable JSON output):
  ```sh
  HOME="$VERIFY_HOME" MAILDUST_MODE=fake MAILDUST_URL="$LOCAL_URL" MAILDUST_ACCESS_TOKEN="$ACCESS_TOKEN" \
    node apps/cli/dist/maildust.mjs overview --json
  HOME="$VERIFY_HOME" MAILDUST_MODE=fake MAILDUST_URL="$LOCAL_URL" MAILDUST_ACCESS_TOKEN="$ACCESS_TOKEN" \
    node apps/cli/dist/maildust.mjs list --place inbox --unread --limit 5 --json
  ```
- Pass handles returned by `list` into batch `conversations` or `conversation` and verify message bodies and handles resolve cleanly.
- Drive MCP over stdio by piping JSON-RPC lines (`initialize`, `tools/list`, `tools/call` for `overview` and `list`) into the MCP binary and asserting valid JSON-RPC responses with `isError !== true`.
- Verify security guards: send a request to `/local/mcp` with `Origin: https://evil.example` (expect `403`) and with an invalid Bearer token (expect `401`).

## Gotchas
- In `fake` mode, connections live in `<home>/Library/Application Support/Maildust/local-connections-sample.json` (not `local-connections.json`), with mode `0600` and SHA-256 `tokenHash` for tokens prefixed with `mdc_`. `launch.mjs` writes this file automatically.
- `overview` and `wait` are intentionally excluded from `local-activity.jsonl`; call `list` or `conversation` when verifying activity log entries and `durationMillis`.
- Never test `send` against a live server; in fake mode, `dryRun: true` or the fake send adapter is safe.
