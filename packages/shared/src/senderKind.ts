import type { ConversationSummary, MessageSummary } from "@maildust/contracts";

const AUTOMATED_LOCAL_PARTS = new Set([
  "noreply",
  "no-reply",
  "no_reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "notifications",
  "notification",
  "notify",
  "alerts",
  "alert",
  "newsletter",
  "newsletters",
  "digest",
  "updates",
  "update",
  "mailer-daemon",
  "postmaster",
  "bounce",
  "bounces",
  "automated",
  "auto",
  "billing",
  "receipts",
  "receipt",
  "invoices",
  "invoice",
  "calendar-notification",
  "system",
  "daemon",
  "marketing",
  "promo",
  "promotions",
  "news",
  "orders",
  "order",
  "shipping",
  "tracking",
  "security",
  "verify",
  "verification",
  "auth",
  "support-noreply",
  "hello-noreply",
]);

const AUTOMATED_LOCAL_PATTERNS: ReadonlyArray<RegExp> = [
  /(^|[._+-])no[-_]?reply($|[._+-])/i,
  /(^|[._+-])do[-_]?not[-_]?reply($|[._+-])/i,
  /(^|[._+-])notifications?($|[._+-])/i,
  /(^|[._+-])bounces?($|[._+-])/i,
  /(^|[._+-])mailer[-_]?daemon($|[._+-])/i,
];

const AUTOMATED_HOST_PREFIXES = [
  "notify.",
  "notifications.",
  "updates.",
  "news.",
  "newsletter.",
  "newsletters.",
  "marketing.",
  "bounce.",
  "bounces.",
  "mg.",
  "em.",
  "sendgrid.",
  "mandrill.",
];

const AUTOMATED_DOMAINS = new Set([
  "substack.com",
  "beehiiv.com",
  "mailchimp.com",
  "postmarkapp.com",
  "amazonses.com",
  "sendgrid.net",
]);

/**
 * Whether an email address is unmistakably automated, transactional, or bulk mail rather than a
 * direct message from a person. Conservative by design so real people are never misclassified.
 */
export function isAutomatedAddress(address: string): boolean {
  const cleaned = address.trim().toLowerCase();
  const atIndex = cleaned.lastIndexOf("@");
  if (atIndex <= 0) return false;
  const local = cleaned.slice(0, atIndex);
  const baseLocal = local.split("+")[0] ?? local;
  const host = cleaned.slice(atIndex + 1);
  if (AUTOMATED_LOCAL_PARTS.has(baseLocal)) return true;
  if (AUTOMATED_LOCAL_PATTERNS.some((pattern) => pattern.test(baseLocal))) return true;
  if (AUTOMATED_DOMAINS.has(host)) return true;
  for (const domain of AUTOMATED_DOMAINS) {
    if (host.endsWith(`.${domain}`)) return true;
  }
  if (host.split(".").length < 3) return false;
  return AUTOMATED_HOST_PREFIXES.some((prefix) => host.startsWith(prefix));
}

/** Whether a message is automated/bulk mail, combining Mail's List-Id signal and sender rules. */
export function isAutomatedMessage(message: Pick<MessageSummary, "from" | "isAutomated">): boolean {
  if (message.isAutomated === true) return true;
  return isAutomatedAddress(message.from.address);
}

/** Whether a conversation's latest message is automated/bulk mail. */
export function isAutomatedConversation(row: ConversationSummary): boolean {
  return isAutomatedMessage(row.latest);
}
