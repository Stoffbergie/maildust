import { Atom } from "effect/reactivity";

export type SocketState = "connecting" | "connected" | "reconnecting";

/** Whether this window's socket to the local server is open, as the RPC protocol reports it. */
export const socketStateAtom = Atom.make<SocketState>("connecting").pipe(Atom.keepAlive);
