import * as fs from "node:fs";

const FORCE_KILL_AFTER_MILLIS = 6_000;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopProcessGroup(pid) {
  if (typeof pid !== "number" || pid <= 0) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {}
  const deadline = Date.now() + FORCE_KILL_AFTER_MILLIS;
  while (Date.now() < deadline && isAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (isAlive(pid)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

async function main() {
  const statePath = process.argv[2];
  if (!statePath) {
    console.error(
      "Usage: node .agents/skills/verify-maildust/scripts/cleanup.mjs <state-file-from-launch>",
    );
    process.exit(1);
  }
  if (!fs.existsSync(statePath)) {
    console.log(JSON.stringify({ cleaned: true, alreadyGone: true }));
    return;
  }

  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  await stopProcessGroup(state.pid);

  if (typeof state.home === "string" && state.home.includes("maildust-verify-home-")) {
    fs.rmSync(state.home, { recursive: true, force: true });
  }
  fs.rmSync(statePath, { force: true });
  console.log(JSON.stringify({ cleaned: true, stoppedPid: state.pid }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
