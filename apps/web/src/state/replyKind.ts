import type { MessageDetail, ReplyKind } from "@mailbridge/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { ownAddressesAtom } from "./places";

/**
 * Reply that thinks: a reply to a message that others were on goes to all of them, never to the
 * user's own addresses. Reply all and forward stay as asked.
 */
export function thoughtfulReplyKind(kind: ReplyKind, detail: MessageDetail): ReplyKind {
  if (kind !== "reply") return kind;
  const own = appAtomRegistry.get(ownAddressesAtom);
  const answered = new Set(
    [detail.summary.from, ...detail.replyTo].map((address) => address.address.trim().toLowerCase()),
  );
  const others = [...detail.to, ...detail.cc].filter((address) => {
    const id = address.address.trim().toLowerCase();
    return !own.has(id) && !answered.has(id);
  });
  return others.length > 0 ? "replyAll" : "reply";
}
