import type { DesktopUpdateState } from "@maildust/contracts";

export function initialUpdateState(
  currentVersion: string,
  disabledReason: string | null = null,
): DesktopUpdateState {
  return {
    status: disabledReason === null ? "idle" : "disabled",
    currentVersion,
    availableVersion: null,
    downloadedVersion: null,
    progressPercent: null,
    message: disabledReason,
  };
}

export function onCheckStarted(state: DesktopUpdateState): DesktopUpdateState {
  if (state.status === "disabled" || state.status === "downloaded") return state;
  if (state.status === "checking") return state;
  return {
    ...state,
    status: "checking",
    progressPercent: null,
    message: null,
  };
}

export function onUpdateAvailable(state: DesktopUpdateState, version: string): DesktopUpdateState {
  if (state.status === "disabled") return state;
  if (state.status === "downloaded" && state.downloadedVersion === version) return state;
  return {
    ...state,
    status: "available",
    availableVersion: version,
    downloadedVersion: null,
    progressPercent: 0,
    message: null,
  };
}

export function onDownloadProgress(state: DesktopUpdateState, percent: number): DesktopUpdateState {
  if (state.status === "disabled" || state.status === "downloaded") return state;
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  if (state.status === "downloading" && state.progressPercent === clamped) return state;
  return {
    ...state,
    status: "downloading",
    progressPercent: clamped,
    message: null,
  };
}

export function onUpdateDownloaded(state: DesktopUpdateState, version: string): DesktopUpdateState {
  if (state.status === "disabled") return state;
  if (state.status === "downloaded" && state.downloadedVersion === version) return state;
  return {
    ...state,
    status: "downloaded",
    availableVersion: version,
    downloadedVersion: version,
    progressPercent: 100,
    message: null,
  };
}

export function onUpdateNotAvailable(state: DesktopUpdateState): DesktopUpdateState {
  if (state.status === "disabled" || state.status === "downloaded") return state;
  if (state.status === "upToDate" && state.availableVersion === null && state.message === null) {
    return state;
  }
  return {
    ...state,
    status: "upToDate",
    availableVersion: null,
    progressPercent: null,
    message: null,
  };
}

export function onUpdateError(state: DesktopUpdateState, message: string): DesktopUpdateState {
  if (state.status === "disabled" || state.status === "downloaded") return state;
  return {
    ...state,
    status: "error",
    progressPercent: null,
    message,
  };
}
