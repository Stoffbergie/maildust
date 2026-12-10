import type { DesktopUpdateState } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const appUpdateAtom = Atom.make<DesktopUpdateState | null>(null).pipe(Atom.keepAlive);

let announcedVersion: string | null = null;

function applyUpdateState(next: DesktopUpdateState | null): void {
  if (next === null) return;
  appAtomRegistry.set(appUpdateAtom, next);
  if (
    next.status === "downloaded" &&
    next.downloadedVersion !== null &&
    next.downloadedVersion !== announcedVersion
  ) {
    announcedVersion = next.downloadedVersion;
    showToast({
      id: "app-update-ready",
      title: `Maildust ${next.downloadedVersion} is ready`,
      description: "Restart now, or it will install next time you quit.",
      timeout: 10_000,
      action: {
        label: "Restart",
        run: () => void installAppUpdate(),
      },
    });
  }
}

/** Keeps the renderer synced with the desktop shell's background auto-updater. */
export function startAppUpdateSync(): () => void {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return () => undefined;
  const stop = desktop.onAppUpdateState(applyUpdateState);
  void desktop.getAppUpdateState().then(applyUpdateState);
  return stop;
}

export function appUpdateCommandState(): string | null {
  const state = appAtomRegistry.get(appUpdateAtom);
  if (state === null) return null;
  switch (state.status) {
    case "downloaded":
      return state.downloadedVersion === null
        ? "Restart to install"
        : `Restart for v${state.downloadedVersion}`;
    case "downloading":
      return `Downloading ${state.progressPercent ?? 0}%`;
    case "available":
      return state.availableVersion === null
        ? "Downloading update"
        : `Downloading v${state.availableVersion}`;
    case "checking":
      return "Checking…";
    case "upToDate":
      return `Up to date (v${state.currentVersion})`;
    case "disabled":
      return state.message;
    case "idle":
    case "error":
      return `v${state.currentVersion}`;
  }
}

export async function installAppUpdate(): Promise<void> {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return;
  const started = await desktop.installAppUpdate();
  if (!started) {
    showToast({
      title: "Couldn't install the update",
      description: "Try checking for updates again.",
      tone: "error",
    });
  }
}

export async function checkForAppUpdates(): Promise<void> {
  const desktop = window.maildustDesktop;
  if (desktop === undefined) return;
  const current = appAtomRegistry.get(appUpdateAtom);
  if (current?.status === "downloaded") {
    await installAppUpdate();
    return;
  }
  const result = await desktop.checkForAppUpdates();
  applyUpdateState(result);
  if (result === null) return;
  switch (result.status) {
    case "disabled":
      showToast({ title: result.message ?? "Updates are not available in this build" });
      return;
    case "upToDate":
      showToast({ title: `Maildust is up to date (v${result.currentVersion})` });
      return;
    case "available":
    case "downloading":
      showToast({
        title:
          result.availableVersion === null
            ? "Downloading update…"
            : `Downloading Maildust v${result.availableVersion}…`,
      });
      return;
    case "downloaded":
      return;
    case "error":
      showToast({
        title: "Couldn't check for updates",
        description: result.message ?? undefined,
        tone: "error",
      });
      return;
    case "idle":
    case "checking":
      return;
  }
}
