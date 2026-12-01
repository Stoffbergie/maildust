import { useAtomValue } from "@effect/atom-react";
import type { AccountId } from "@mailbridge/contracts";

import { signatureIn, signatures } from "~/state/signatures";

import { HtmlFrame } from "../reader/MessageBody";

/**
 * The signature Mail puts on mail from the chosen account, under what the user writes. It follows
 * From, and is added when the message goes; what the user typed is never touched. Each signature
 * gets a frame of its own, so one account's signature never shows under another's while the new
 * one is prepared.
 */
export function SignaturePreview({ accountId }: { readonly accountId: AccountId | null }) {
  const loaded = useAtomValue(signatures.atom).value;
  const signature = signatureIn(loaded, accountId);
  if (signature === null || signature.html.trim() === "") return null;
  return (
    <div inert className="pointer-events-none select-none opacity-80" data-signature="">
      <HtmlFrame key={signature.id} html={signature.html} foldQuotes={false} kind="written" />
    </div>
  );
}
