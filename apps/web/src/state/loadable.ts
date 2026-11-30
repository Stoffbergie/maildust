import * as Cause from "effect/Cause";
import type * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type * as MailClient from "../rpc/client";
import { runMail } from "../rpc/runtime";

export interface Loadable<A> {
  readonly value: A | null;
  readonly error: unknown;
  readonly loading: boolean;
  /** When the request behind `value` started, so optimistic patches know whether it saw them. */
  readonly requestedAt: number;
}

export function failureOf(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) return null;
  return Cause.squash(exit.cause);
}

/**
 * A server read that loads when first read, keeps its last value while it reloads, and coalesces
 * refreshes that arrive while one is running.
 */
export function makeLoadable<A, E>(load: Effect.Effect<A, E, MailClient.MailClient>) {
  let running = false;
  let again = false;

  const atom: Atom.Writable<Loadable<A>, Loadable<A>> = Atom.writable(
    (): Loadable<A> => {
      queueMicrotask(refresh);
      return { value: null, error: null, loading: true, requestedAt: 0 };
    },
    (context, value: Loadable<A>) => context.setSelf(value),
  ).pipe(Atom.keepAlive);

  async function refresh(): Promise<void> {
    if (running) {
      again = true;
      return;
    }
    running = true;
    const requestedAt = Date.now();
    const exit = await runMail(load);
    const current = appAtomRegistry.get(atom);
    if (Exit.isSuccess(exit)) {
      appAtomRegistry.set(atom, { value: exit.value, error: null, loading: false, requestedAt });
    } else {
      appAtomRegistry.set(atom, { ...current, error: failureOf(exit), loading: false });
    }
    running = false;
    if (again) {
      again = false;
      void refresh();
    }
  }

  return { atom, refresh };
}
