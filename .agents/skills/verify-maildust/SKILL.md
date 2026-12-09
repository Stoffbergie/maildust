---
name: verify-maildust
description: Launch an isolated fake-mode Maildust stack (server, web UI, and seeded local CLI/MCP connection), verify readiness, drive critical flows, capture evidence, and tear down cleanly without touching real Apple Mail or other worktrees.
---

# Verify Maildust

Proves changes in Maildust against a fully isolated fake-mode instance. Never touches `~/Library/Mail`, never talks to Apple Mail, and uses dynamic loopback ports plus a throwaway `HOME` so multiple worktrees run side by side safely.

> Live and read-only modes require macOS with Apple Mail and Full Disk Access. On Linux (and for all automated development proof), always run in `fake` mode. Never send real mail or modify real mailboxes.

## Launch

Run the launcher helper from the worktree root:

```sh
node .agents/skills/verify-maildust/scripts/launch.mjs
```

It picks two free loopback ports (`MAILDUST_PORT` and `PORT`), creates a temporary `HOME` under `/tmp/maildust-verify-*`, seeds a `0600` `local-connections-sample.json` with a full-access `mdc_` token for `acct-personal` and `acct-work`, starts `node scripts/dev-runner.ts dev --fake` with `MAILDUST_FAKE_ARRIVAL_SECONDS=0` in its own process group, waits for `/health` and the Vite web server, and writes a JSON state file at `<state-file>` (printed on stdout).

Save the returned state file path:

```sh
STATE=$(node .agents/skills/verify-maildust/scripts/launch.mjs)
cat "$STATE"
```

Key fields in `$STATE`:
- `pid`: process-group leader PID of `dev-runner.ts`
- `home`: isolated `HOME` holding `Library/Application Support/Maildust/`
- `serverPort`, `webPort`, `webUrl` (`http://localhost:<webPort>/#token=<token>`)
- `localUrl` (`http://127.0.0.1:<serverPort>/local/rpc`)
- `accessToken`: seeded `mdc_...` Bearer token for CLI and MCP calls
- `logFile`: combined server + Vite stdout/stderr log

## Doctor

One command confirms the isolated stack is ready or names what is missing:

```sh
node .agents/skills/verify-maildust/scripts/doctor.mjs "$STATE"
```

Doctor checks:
1. The launched `dev-runner.ts` process is alive.
2. `GET http://127.0.0.1:<serverPort>/health` returns `200`.
3. `GET http://localhost:<webPort>/` returns `200`.
4. `<home>/Library/Application Support/Maildust/local-endpoint-sample.json` exists and points at `serverPort`.
5. Authenticated `GET http://127.0.0.1:<serverPort>/local/groups` with `accessToken` returns `200` and includes `read`.
6. `GET http://127.0.0.1:<serverPort>/local/groups` with an `Origin` header returns `403`.

## Drive

- **Web UI**: open `webUrl` from `$STATE` in an automated browser (`browser-harness`, Playwright, or Electron). Use the accessible roles and `aria-label` selectors documented in `features/`. Do not strip `#token=...` from the URL.
- **CLI**: run the built CLI (`pnpm --filter @maildust/cli build` first if `apps/cli/dist/maildust.mjs` is missing) with:
  ```sh
  HOME="$VERIFY_HOME" MAILDUST_MODE=fake MAILDUST_URL="$LOCAL_URL" MAILDUST_ACCESS_TOKEN="$ACCESS_TOKEN" \
    node apps/cli/dist/maildust.mjs overview
  ```
- **MCP**: send newline-delimited JSON-RPC 2.0 over stdio to `apps/mcp-pipe/target/release/maildust-mcp` (when built via `cargo build --release --locked --manifest-path apps/mcp-pipe/Cargo.toml`) or `node apps/cli/dist/maildust.mjs mcp` with the same environment variables, or POST JSON-RPC directly to `http://127.0.0.1:<serverPort>/local/mcp`.
- **Mapped flows**: see [features/README.md](features/README.md) for the critical flows and gotchas.

## Evidence

Store evidence **outside** `$VERIFY_HOME` and **outside** the git worktree so cleanup never deletes it and nothing gets committed accidentally. Recommended path:

```sh
EVIDENCE_DIR="/tmp/maildust-evidence-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$EVIDENCE_DIR"
```

Capture what proves the change:
- **UI changes**: full-viewport screenshots (light and dark if styling changed) plus DOM text/state snapshots saved to `$EVIDENCE_DIR/*.png` and `$EVIDENCE_DIR/*.json`.
- **Local CLI / MCP / server changes**: raw JSON responses or benchmark output saved to `$EVIDENCE_DIR/*.json`, plus any relevant lines from `logFile`.
- Never log or copy real email subjects, senders, or bodies from a real Mac store; fake-mode fixture data is safe.

## Cleanup

Always tear down using the state file so only the captured process group is stopped:

```sh
node .agents/skills/verify-maildust/scripts/cleanup.mjs "$STATE"
```

Never kill processes by name (`pkill`/`killall`). After cleanup, confirm your files in `$EVIDENCE_DIR` still exist.

## Helpers

- `scripts/launch.mjs` — starts an isolated fake-mode stack on dynamic ports and prints the state file path.
- `scripts/doctor.mjs` — verifies server health, web UI, endpoint publication, auth, and `Origin` rejection.
- `scripts/cleanup.mjs` — stops only the launched process group by PID and deletes the temporary `HOME` and state file.
