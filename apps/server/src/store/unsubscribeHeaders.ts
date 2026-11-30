import type { UnsubscribeOffer } from "@mailbridge/contracts";
import type { ParsedMail } from "mailparser";

import { readUnsubscribeOffer } from "../unsubscribe/unsubscribeOffer.ts";

/** The `unsubscribe` field of a message's detail, read from its parsed file. */
export function unsubscribeOfferOf(
  mail: ParsedMail,
  fromAddress: string,
): { readonly unsubscribe?: UnsubscribeOffer } {
  const offer = readUnsubscribeOffer({
    headerLines: mail.headerLines.map((header) => header.line),
    fromAddress,
    html: typeof mail.html === "string" ? mail.html : null,
    text: typeof mail.text === "string" ? mail.text : null,
  });
  return offer === null ? {} : { unsubscribe: offer };
}
