import * as fs from "node:fs";
import * as path from "node:path";

async function check(name, run) {
  try {
    const detail = await run();
    return { name, ok: true, detail };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

async function main() {
  const statePath = process.argv[2];
  if (!statePath || !fs.existsSync(statePath)) {
    console.error(
      "Usage: node .agents/skills/verify-maildust/scripts/doctor.mjs <state-file-from-launch>",
    );
    process.exit(1);
  }

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const endpointFile = path.join(
    state.home,
    "Library",
    "Application Support",
    "Maildust",
    "local-endpoint-sample.json",
  );

  const checks = await Promise.all([
    check("process-alive", async () => {
      process.kill(state.pid, 0);
      return `pid ${state.pid}`;
    }),
    check("server-health", async () => {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/health`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return `HTTP ${res.status}`;
    }),
    check("web-ui", async () => {
      const res = await fetch(`http://localhost:${state.webPort}/`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return `HTTP ${res.status}`;
    }),
    check("endpoint-published", async () => {
      const content = JSON.parse(fs.readFileSync(endpointFile, "utf8"));
      if (content.url !== state.localUrl) {
        throw new Error(`Expected ${state.localUrl}, got ${String(content.url)}`);
      }
      return content.url;
    }),
    check("local-auth", async () => {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/local/groups`, {
        headers: { Authorization: `Bearer ${state.accessToken}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body.groups) || !body.groups.includes("read")) {
        throw new Error(`Unexpected groups: ${JSON.stringify(body)}`);
      }
      return `groups=${body.groups.join(",")}`;
    }),
    check("origin-guard", async () => {
      const res = await fetch(`http://127.0.0.1:${state.serverPort}/local/groups`, {
        headers: {
          Origin: "https://evil.example",
          Authorization: `Bearer ${state.accessToken}`,
        },
      });
      if (res.status !== 403) throw new Error(`Expected 403, got ${res.status}`);
      return "HTTP 403";
    }),
  ]);

  const allOk = checks.every((item) => item.ok);
  console.log(JSON.stringify({ ready: allOk, checks }, null, 2));
  if (!allOk) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
