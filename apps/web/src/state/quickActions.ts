import type { MessageDetail, MessageId } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { openWebLink } from "../lib/links";
import { showToast } from "../lib/toasts";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { openLatestDetail } from "./openMessage";
import { acknowledgeOpenConversation } from "./selection";

const COPIED_MILLIS = 1_600;

/** The message whose code was just copied, so its chip can say so for a moment. */
export const copiedCodeAtom = Atom.make<MessageId | null>(null).pipe(Atom.keepAlive);

let copiedTimer: ReturnType<typeof setTimeout> | undefined;

export async function copyCode(detail: MessageDetail) {
  const code = detail.quickActions?.code ?? null;
  if (code === null) return;
  acknowledgeOpenConversation();
  try {
    await navigator.clipboard.writeText(code.value);
  } catch {
    showToast({ title: "Couldn't copy the code", tone: "error" });
    return;
  }
  appAtomRegistry.set(copiedCodeAtom, detail.summary.id);
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => appAtomRegistry.set(copiedCodeAtom, null), COPIED_MILLIS);
}

export function openMainAction(detail: MessageDetail) {
  const action = detail.quickActions?.action ?? null;
  if (action === null) return;
  acknowledgeOpenConversation();
  openWebLink(action.url);
}

export function openMessageHasCode(): boolean {
  return (openLatestDetail()?.quickActions?.code ?? null) !== null;
}

export function openMessageHasAction(): boolean {
  return (openLatestDetail()?.quickActions?.action ?? null) !== null;
}

export function copyOpenCode() {
  const detail = openLatestDetail();
  if (detail !== null) void copyCode(detail);
}

export function openOpenAction() {
  const detail = openLatestDetail();
  if (detail !== null) openMainAction(detail);
}
