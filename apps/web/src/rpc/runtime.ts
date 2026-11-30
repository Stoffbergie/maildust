import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import { AtomRegistry, Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atomRegistry";
import * as MailClient from "./client";

export const mailRuntime = Atom.runtime(MailClient.layer);

appAtomRegistry.mount(mailRuntime);

/** Runs one effect against this window's RPC client, outside any atom. */
export function runMail<A, E>(
  effect: Effect.Effect<A, E, MailClient.MailClient>,
  options?: { readonly signal?: AbortSignal },
): Promise<Exit.Exit<A, E | MailClient.MissingConnectionError>> {
  const program = AtomRegistry.getResult(appAtomRegistry, mailRuntime, {
    suspendOnWaiting: true,
  }).pipe(Effect.flatMap((context) => Effect.provideContext(effect, context)));
  return Effect.runPromiseExit(program, options);
}
