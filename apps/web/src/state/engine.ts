import { MAIL_METHODS, MailControllerUnavailableError } from "@mailbridge/contracts";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";
import { failureOf } from "./loadable";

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

/** Brings Apple Mail back as a normal app, in front, with its Dock icon and window. */
export async function showAppleMail(): Promise<void> {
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
