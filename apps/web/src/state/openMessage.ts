import type {
  ConversationId,
  ConversationSummary,
  MessageDetail,
  MessageSummary,
} from "@maildust/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { conversationFamily, conversationViewKey, detailAtomFor, newestMessage } from "./reader";
import type { ListKey } from "./scopes";
import { openConversationAtom } from "./selection";

/** How long a command waits for the open conversation's message before it gives up. */
const DETAIL_WAIT_MILLIS = 15_000;

/**
 * The message the open conversation shows open as its newest, as far as it has arrived. A
 * conversation that has been chosen but is not on screen yet is still the open one: commands act
 * on it, and wait for it.
 */
export type OpenDetail =
  | { readonly _tag: "none" }
  | { readonly _tag: "loading"; readonly conversationId: ConversationId }
  | { readonly _tag: "ready"; readonly detail: MessageDetail }
  | { readonly _tag: "missing"; readonly conversationId: ConversationId };

const noDetailAtom = Atom.make<OpenDetail>({ _tag: "none" });

const conversationDetailFamily = Atom.family((key: string) => {
  const { conversationId, viewKey, latest } = JSON.parse(key) as {
    readonly conversationId: ConversationId;
    readonly viewKey: ReturnType<typeof conversationViewKey>;
    readonly latest: MessageSummary;
  };
  return Atom.make((get): OpenDetail => {
    const conversation = get(conversationFamily(viewKey));
    if (conversation._tag === "Initial") return { _tag: "loading", conversationId };
    const fromServer = conversation._tag === "Success" ? conversation.value.messages : null;
    const detail = get(detailAtomFor(newestMessage(latest, fromServer)));
    if (detail._tag === "Initial") return { _tag: "loading", conversationId };
    if (detail._tag === "Failure") return { _tag: "missing", conversationId };
    return { _tag: "ready", detail: detail.value };
  });
});

/** The newest message of a given conversation, as far as it has arrived. */
export function conversationDetailAtom(row: ConversationSummary | null, listKey: ListKey) {
  if (row === null) return noDetailAtom;
  return conversationDetailFamily(
    JSON.stringify({
      conversationId: row.conversationId,
      viewKey: conversationViewKey(row.conversationId, listKey),
      latest: row.latest,
    }),
  );
}

export const openDetailAtom = Atom.make((get): OpenDetail => {
  const open = get(openConversationAtom);
  if (open === null) return { _tag: "none" };
  return get(conversationDetailAtom(open.row, open.listKey));
});

/** The open conversation's newest message once it has arrived. */
export const openLatestDetailAtom = Atom.make((get): MessageDetail | null => {
  const state = get(openDetailAtom);
  return state._tag === "ready" ? state.detail : null;
});

export function openLatestDetail(): MessageDetail | null {
  return appAtomRegistry.get(openLatestDetailAtom);
}

/**
 * Whether the open conversation's newest message could do something: it has arrived and passes
 * the check, or it is still on its way, when the command waits for it and checks then.
 */
export function openDetailMight(check: (detail: MessageDetail) => boolean): boolean {
  const state = appAtomRegistry.get(openDetailAtom);
  if (state._tag === "loading") return true;
  return state._tag === "ready" && check(state.detail);
}

/**
 * The open conversation's newest message, waited for when it has not arrived yet. Null when it
 * is gone, when another conversation is opened first, or after a long wait.
 */
export function whenOpenDetail(): Promise<MessageDetail | null> {
  const start = appAtomRegistry.get(openDetailAtom);
  if (start._tag === "ready") return Promise.resolve(start.detail);
  if (start._tag !== "loading") return Promise.resolve(null);
  return new Promise((resolve) => {
    let finished = false;
    let unsubscribe: () => void = () => undefined;
    const finish = (detail: MessageDetail | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(detail);
    };
    const timer = setTimeout(() => finish(null), DETAIL_WAIT_MILLIS);
    unsubscribe = appAtomRegistry.subscribe(openDetailAtom, (state) => {
      if (state._tag === "loading" && state.conversationId === start.conversationId) return;
      const isSameConversation =
        state._tag === "ready" && state.detail.summary.conversationId === start.conversationId;
      finish(state._tag === "ready" && isSameConversation ? state.detail : null);
    });
  });
}

/** Commands waiting for the open conversation's message, by command and conversation. */
const waitingCommands = new Set<string>();

/**
 * Runs a command on the open conversation's newest message once it has arrived. While it waits,
 * the same command for the same conversation is not queued again, so a held key acts once.
 */
export async function actOnOpenDetail(
  command: string,
  act: (detail: MessageDetail) => void | Promise<void>,
): Promise<void> {
  const open = appAtomRegistry.get(openConversationAtom);
  if (open === null) return;
  const key = `${command}:${open.row.conversationId}`;
  if (waitingCommands.has(key)) return;
  waitingCommands.add(key);
  try {
    const detail = await whenOpenDetail();
    if (detail !== null) await act(detail);
  } finally {
    waitingCommands.delete(key);
  }
}
