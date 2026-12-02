import type { DesktopSettingsPane } from "@maildust/contracts";

const SETTINGS_URLS: Record<DesktopSettingsPane, string> = {
  fullDiskAccess: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  mailNotifications:
    "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.apple.mail",
};

export function isDesktop(): boolean {
  return typeof window !== "undefined" && window.maildustDesktop !== undefined;
}

/** Opens a System Settings pane: through the desktop shell, or as a link in a browser. */
export function openSystemSettings(pane: DesktopSettingsPane): void {
  const desktop = window.maildustDesktop;
  if (desktop !== undefined) {
    void desktop.openSystemSettings(pane);
    return;
  }
  window.location.href = SETTINGS_URLS[pane];
}

/** Quits and reopens the desktop app. Does nothing in a browser. */
export function relaunchApp(): void {
  window.maildustDesktop?.relaunch();
}
