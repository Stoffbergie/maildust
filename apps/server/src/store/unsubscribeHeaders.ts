import type { UnsubscribeOffer } from "@maildust/contracts";

import { readUnsubscribeOffer } from "../unsubscribe/unsubscribeOffer.ts";
import type { ParsedMessageMail } from "./emlxMessage.ts";

/** The `unsubscribe` field of a message's detail, read from its parsed file. */
export function unsubscribeOfferOf(
  mail: ParsedMessageMail,
  fromAddress: string,
): { readonly unsubscribe?: UnsubscribeOffer } {
  const offer = readUnsubscribeOffer({
    headerLines: mail.headerLines,
    fromAddress,
    html: mail.html,
    text: mail.text,
  });
  return offer === null ? {} : { unsubscribe: offer };
}
