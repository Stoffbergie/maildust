import type { DesktopUpdateState } from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { type ToastProgress, closeToast, showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const appUpdateAtom = Atom.make<DesktopUpdateState | null>(null).pipe(Atom.keepAlive);

const UPDATE_TOAST_ID = "app-update";

let announcedVersion: string | null = null;
let dismissedDownloadKey: string | null = null;
let manualCheckPending = false;
let downloadToastShown = false;

function downloadKeyOf(state: DesktopUpdateState): string {
  return state.availableVersion ?? "pending";
}

function downloadProgressOf(state: DesktopUpdateState): ToastProgress {
  if (
    state.status === "downloading" &&
    state.progressPercent !== null &&
    state.progressPercent > 0
  ) {
    return { kind: "determinate", percent: state.progressPercent };
  }
  return { kind: "indeterminate" };
}

function showCheckingToast(): void {
  showToast({
    id: UPDATE_TOAST_ID,
    title: "Checking for updates…",
    progress: { kind: "indeterminate" },
    timeout: 0,
    onClose: () => {
      manualCheckPending = false;
    },
  });
}

function showDownloadToast(state: DesktopUpdateState): void {
  const key = downloadKeyOf(state);
  if (dismissedDownloadKey === key) return;
  downloadToastShown = true;
  showToast({
    id: UPDATE_TOAST_ID,
    title:
      state.availableVersion === null
        ? "Downloading update…"
        : `Downloading Maildust v${state.availableVersion}`,
    progress: downloadProgressOf(state),
    timeout: 0,
    onClose: () => {
      dismissedDownloadKey = key;
      downloadToastShown = false;
    },
  });
}

function applyUpdateState(next: DesktopUpdateState | null): void {
  if (next === null) return;
  appAtomRegistry.set(appUpdateAtom, next);
  switch (next.status) {
    case "checking":
      if (manualCheckPending) showCheckingToast();
      return;
    case "available":
    case "downloading":
      manualCheckPending = false;
      showDownloadToast(next);
      return;
    case "downloaded": {
      const progressToastVisible = downloadToastShown || manualCheckPending;
      manualCheckPending = false;
      downloadToastShown = false;
      dismissedDownloadKey = null;
      if (next.downloadedVersion === null) {
        if (progressToastVisible) closeToast(UPDATE_TOAST_ID);
        return;
      }
      if (next.downloadedVersion === announcedVersion && !progressToastVisible) return;
      announcedVersion = next.downloadedVersion;
      showToast({
        id: UPDATE_TOAST_ID,
        title: `Maildust ${next.downloadedVersion} is ready`,
        description: "Restart now, or it will install next time you quit.",
        timeout: 10_000,
        action: {
          label: "Restart",
          run: () => void installAppUpdate(),
        },
      });
      return;
    }
    case "upToDate":
      if (!manualCheckPending) return;
      manualCheckPending = false;
      showToast({
        id: UPDATE_TOAST_ID,
        title: `Maildust is up to date (v${next.currentVersion})`,
      });
      return;
    case "disabled":
      if (!manualCheckPending) return;
      manualCheckPending = false;
      showToast({
        id: UPDATE_TOAST_ID,
        title: next.message ?? "Updates are not available in this build",
      });
      return;
    case "error": {
      const wasManual = manualCheckPending;
      const wasDownloading = downloadToastShown;
      manualCheckPending = false;
      downloadToastShown = false;
      if (!wasManual && !wasDownloading) return;
      showToast({
        id: UPDATE_TOAST_ID,
        title: wasDownloading ? "Update download failed" : "Couldn't check for updates",
        description: next.message ?? undefined,
        tone: "error",
      });
      return;
    }
    case "idle":
      if (manualCheckPending) {
        manualCheckPending = false;
        closeToast(UPDATE_TOAST_ID);
      }
      return;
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
    const fresh = await desktop.getAppUpdateState().catch(() => null);
    if (fresh !== null) {
      appAtomRegistry.set(appUpdateAtom, fresh);
    }
    showToast({
      id: UPDATE_TOAST_ID,
      title: "Couldn't install the update",
      description: fresh?.message ?? "Try checking for updates again.",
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
  dismissedDownloadKey = null;
  if (current?.status === "available" || current?.status === "downloading") {
    showDownloadToast(current);
    return;
  }
  manualCheckPending = true;
  showCheckingToast();
  try {
    const result = await desktop.checkForAppUpdates();
    if (result === null) {
      if (manualCheckPending) {
        manualCheckPending = false;
        closeToast(UPDATE_TOAST_ID);
      }
      return;
    }
    applyUpdateState(result);
  } catch {
    if (manualCheckPending) {
      manualCheckPending = false;
      showToast({
        id: UPDATE_TOAST_ID,
        title: "Couldn't check for updates",
        tone: "error",
      });
    }
  }
}
