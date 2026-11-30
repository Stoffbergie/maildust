import type { CorrespondentHistory } from "@mailbridge/contracts";
import type { IdentityVerdict } from "@mailbridge/shared/identityGuard";
import { preSendConcerns } from "@mailbridge/shared/preSendChecks";

import type { ComposeDraft } from "./compose";
import { signatureFor } from "./signatures";

/**
 * Specific things worth a second look before a draft goes, each one short sentence: a missing
 * attachment, a greeting naming someone else, a From the user never uses with these people. Never
 * a reason to block the send.
 */
export function concernsBeforeSend(
  draft: ComposeDraft,
  history: ReadonlyArray<CorrespondentHistory>,
  verdict: IdentityVerdict | null,
): ReadonlyArray<string> {
  const signature = signatureFor(draft.accountId);
  const quoted = draft.quoted === null ? "" : `\n\n${draft.quoted.text}`;
  const signed = signature === null ? "" : `\n\n${signature.text}`;
  const concerns = preSendConcerns(
    {
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      text: `${draft.text}${signed}${quoted}`,
      attachments: draft.attachments,
      replyContext: draft.replyContext,
    },
    { correspondents: history, signature: signature?.text ?? null, now: new Date() },
  ).map((concern) => concern.message);
  const warning = verdict?.warning ?? null;
  return warning === null ? concerns : [warning.message, ...concerns];
}
