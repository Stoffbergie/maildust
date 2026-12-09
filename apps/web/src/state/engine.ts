import { MAIL_METHODS, MailControllerUnavailableError } from "@maildust/contracts";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { failureOf } from "./loadable";
import { engineStatusAtom } from "./mail";

const isControllerUnavailable = Schema.is(MailControllerUnavailableError);

/** True while a request to start Mail is on its way. */
export const startingMailAtom = Atom.make(false).pipe(Atom.keepAlive);

/** Asks the server to start Mail hidden in the background. The status stream reports the result. */
export async function startMail(): Promise<void> {
  if (appAtomRegistry.get(startingMailAtom)) return;
  appAtomRegistry.set(startingMailAtom, true);
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.engineStartMail]({})),
  );
  appAtomRegistry.set(startingMailAtom, false);
  if (Exit.isSuccess(exit)) return;
  const error = failureOf(exit);
  showToast({
    title: "Couldn't start Mail",
    description: isControllerUnavailable(error) ? error.message : "Try again in a moment.",
    tone: "error",
  });
}

let isRefreshingEngineStatus = false;

/** Asks the server to read Mail's state again now. The status stream reports any change. */
export function refreshEngineStatus(): void {
  if (isRefreshingEngineStatus) return;
  isRefreshingEngineStatus = true;
  const refreshed = runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.engineGetStatus]({})),
  );
  void refreshed.finally(() => {
    isRefreshingEngineStatus = false;
  });
}

let isTogglingAppleMail = false;

function isAppleMailShown(): boolean | null {
  const status = appAtomRegistry.get(engineStatusAtom);
  if (status._tag !== "Success") return null;
  return status.value.mail.normalApp;
}

/** Whether Apple Mail runs as a normal app with its Dock icon, for the palette. */
export function appleMailState(): string | null {
  const shown = isAppleMailShown();
  if (shown === null) return null;
  return shown ? "On" : "Off";
}

/** Shows Apple Mail as a normal app, or puts it back in the background when it is one. */
export function toggleAppleMail(): void {
  if (isTogglingAppleMail) return;
  isTogglingAppleMail = true;
  const toggled = isAppleMailShown() === true ? hideAppleMail() : showAppleMail();
  void toggled.finally(() => {
    isTogglingAppleMail = false;
  });
}

/** Puts Apple Mail in the background with no Dock icon. Resolves to null on success, else why not. */
export async function runHideAppleMail(): Promise<string | null> {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.engineHideMail]({})),
  );
  if (Exit.isSuccess(exit)) return null;
  const error = failureOf(exit);
  return isControllerUnavailable(error) ? error.message : "Try again in a moment.";
}

async function hideAppleMail(): Promise<void> {
  const problem = await runHideAppleMail();
  if (problem === null) return;
  showToast({
    title: "Couldn't put Apple Mail in the background",
    description: problem,
    tone: "error",
  });
}

async function showAppleMail(): Promise<void> {
  const exit = await runMail(
    MailClient.MailClient.use((client) => client[MAIL_METHODS.engineShowMail]({})),
  );
  if (Exit.isSuccess(exit)) return;
  const error = failureOf(exit);
  showToast({
    title: "Couldn't show Apple Mail",
    description: isControllerUnavailable(error) ? error.message : "Try again in a moment.",
    tone: "error",
  });
}

let isRestartingAppleMail = false;

/** Whether Apple Mail can be restarted quietly from the command palette right now. */
export function canRestartAppleMail(): boolean {
  const status = appAtomRegistry.get(engineStatusAtom);
  if (status._tag !== "Success") return false;
  return status.value.mode === "live" && status.value.mail.running;
}

/** Politely quits Apple Mail and starts it again quietly in the background to reclaim memory. */
export function restartAppleMail(): void {
  if (isRestartingAppleMail) return;
  isRestartingAppleMail = true;
  void runMail(MailClient.MailClient.use((client) => client[MAIL_METHODS.engineRestartMail]({})))
    .then((exit) => {
      if (Exit.isSuccess(exit)) {
        showToast({ title: "Apple Mail restarted in the background" });
        return;
      }
      const error = failureOf(exit);
      showToast({
        title: "Couldn't restart Apple Mail",
        description: isControllerUnavailable(error) ? error.message : "Try again in a moment.",
        tone: "error",
      });
    })
    .finally(() => {
      isRestartingAppleMail = false;
    });
}
