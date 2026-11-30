import type { MessageDetail } from "@mailbridge/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { detailAtomFor } from "./reader";
import { openConversationAtom } from "./selection";

/** The full detail of the open conversation's newest message, once it has loaded. */
export const openLatestDetailAtom = Atom.make((get): MessageDetail | null => {
  const open = get(openConversationAtom);
  if (open === null) return null;
  const detail = get(detailAtomFor(open.row.latest));
  return detail._tag === "Success" ? detail.value : null;
});

export function openLatestDetail(): MessageDetail | null {
  return appAtomRegistry.get(openLatestDetailAtom);
}
