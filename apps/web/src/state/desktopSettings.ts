import type { DesktopLaunchAtLogin, DesktopMailLinkHandler } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";

interface DesktopSettings {
  readonly mailLinks: DesktopMailLinkHandler | null;
  readonly login: DesktopLaunchAtLogin | null;
}

/** How the Mac treats Mailbridge, read from the desktop shell when the command list opens. */
export const desktopSettingsAtom = Atom.make<DesktopSettings>({
  mailLinks: null,
  login: null,
}).pipe(Atom.keepAlive);

function update(patch: Partial<DesktopSettings>) {
  appAtomRegistry.update(desktopSettingsAtom, (current) => ({ ...current, ...patch }));
}

export function refreshDesktopSettings() {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return;
  void desktop.getMailLinkHandler().then((mailLinks) => update({ mailLinks }));
  void desktop.getLaunchAtLogin().then((login) => update({ login }));
}

export function hasDesktopSettings(): boolean {
  return window.mailbridgeDesktop !== undefined;
}

const ONLY_INSTALLED = "Only in the installed app";

export function mailLinksState(): string | null {
  const mailLinks = appAtomRegistry.get(desktopSettingsAtom).mailLinks;
  if (mailLinks === null) return null;
  if (mailLinks.isDefault) return "On";
  if (!mailLinks.canChange) return ONLY_INSTALLED;
  return mailLinks.currentAppName === null ? "Off" : `Now ${mailLinks.currentAppName}`;
}

export function loginState(): string | null {
  const login = appAtomRegistry.get(desktopSettingsAtom).login;
  if (login === null) return null;
  if (!login.canChange) return ONLY_INSTALLED;
  if (login.needsApproval) return "Waiting for approval in System Settings";
  return login.enabled ? "On" : "Off";
}

/** Makes Mailbridge open mail links clicked anywhere on the Mac. Only on the user's say-so. */
export async function makeDefaultMailApp() {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return;
  const current = await desktop.getMailLinkHandler();
  if (current.isDefault) {
    update({ mailLinks: current });
    showToast({ title: "Mailbridge already opens mail links" });
    return;
  }
  if (!current.canChange) {
    showToast({ title: "Only the installed app can open mail links" });
    return;
  }
  const result = await desktop.makeDefaultMailLinkHandler();
  update({ mailLinks: result });
  showToast(
    result.isDefault
      ? { title: "Mail links now open in Mailbridge" }
      : { title: "macOS kept the current mail app", tone: "error" },
  );
}

/** Turns starting Mailbridge at login on or off. */
export async function toggleLaunchAtLogin() {
  const desktop = window.mailbridgeDesktop;
  if (desktop === undefined) return;
  const current = await desktop.getLaunchAtLogin();
  if (!current.canChange) {
    showToast({ title: "Only the installed app can start at login" });
    return;
  }
  const result = await desktop.setLaunchAtLogin(!current.enabled);
  update({ login: result });
  if (result.needsApproval) {
    showToast({ title: "Approve Mailbridge in System Settings, Login Items" });
    return;
  }
  showToast({
    title: result.enabled ? "Mailbridge starts at login" : "Mailbridge no longer starts at login",
  });
}
