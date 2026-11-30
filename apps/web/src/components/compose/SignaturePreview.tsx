import { useAtomValue } from "@effect/atom-react";
import type { AccountId } from "@mailbridge/contracts";

import { signatureIn, signatures } from "~/state/signatures";

import { HtmlFrame } from "../reader/MessageBody";

/**
 * The signature Mail puts on mail from the chosen account, under what the user writes. It follows
 * From, and is added when the message goes; what the user typed is never touched.
 */
export function SignaturePreview({ accountId }: { readonly accountId: AccountId | null }) {
  const loaded = useAtomValue(signatures.atom).value;
  const signature = signatureIn(loaded, accountId);
  if (signature === null || signature.html.trim() === "") return null;
  return (
    <div className="pointer-events-none select-none opacity-80" data-signature="">
      <HtmlFrame html={signature.html} foldQuotes={false} kind="written" />
    </div>
  );
}
