import type { MailScript } from "../MailScripting.ts";

/** Mail's Get Mail for every account. Not yet run against Mail. */
export function checkForNewMailScript(): MailScript {
  return {
    name: "checkForNewMail",
    source: 'tell application "Mail" to check for new mail',
    intent: { _tag: "checkForNewMail" },
  };
}
