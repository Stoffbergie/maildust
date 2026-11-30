/**
 * Message links use their own scheme, never the app's `mailbridge:` one. `mailbridge://app` is
 * the privileged origin the UI is served from and is never declared to macOS, so no other app can
 * open or imitate an app page through it; this scheme only ever carries a message reference into
 * the app and is never loaded as a page.
 */
export const MESSAGE_LINK_SCHEME = "mailbridge-link";
const MESSAGE_LINK_HOST = "message";
const MAX_LINK_LENGTH = 4096;
const MAX_FIELD_LENGTH = 2048;

export interface MessageLinkFields {
  readonly accountId: string;
  readonly key: string;
  readonly mailboxId: string;
  readonly messageId: string;
}

/**
 * `mailbridge-link://message?account=<account>&key=<Message-ID>&mailbox=<mailbox>&id=<message>`.
 * The account and the RFC Message-ID identify the message; mailbox and id say where it was when
 * the link was made, so it opens fast, and the key still finds it after a move.
 */
export function createMessageLink(fields: MessageLinkFields): string {
  const url = new URL(`${MESSAGE_LINK_SCHEME}://${MESSAGE_LINK_HOST}`);
  url.searchParams.set("account", fields.accountId);
  url.searchParams.set("key", fields.key);
  url.searchParams.set("mailbox", fields.mailboxId);
  url.searchParams.set("id", fields.messageId);
  return url.toString();
}

function readField(url: URL, name: string): string | null {
  const value = url.searchParams.get(name);
  if (value === null || value === "" || value.length > MAX_FIELD_LENGTH) return null;
  return value;
}

export function parseMessageLink(link: string): MessageLinkFields | null {
  if (link.length > MAX_LINK_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== `${MESSAGE_LINK_SCHEME}:` || url.host !== MESSAGE_LINK_HOST) return null;
  const accountId = readField(url, "account");
  const key = readField(url, "key");
  const mailboxId = readField(url, "mailbox");
  const messageId = readField(url, "id");
  if (accountId === null || key === null || mailboxId === null || messageId === null) return null;
  return { accountId, key, mailboxId, messageId };
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The link for a target from the UI, or null when it does not make a link that parses back. */
export function linkForTarget(target: unknown): string | null {
  if (typeof target !== "object" || target === null) return null;
  if (!("accountId" in target) || !("message" in target)) return null;
  const message = target.message;
  if (typeof message !== "object" || message === null) return null;
  if (!("id" in message) || !("key" in message) || !("mailboxId" in message)) return null;
  const accountId = readString(target.accountId);
  const key = readString(message.key);
  const mailboxId = readString(message.mailboxId);
  const messageId = readString(message.id);
  if (accountId === null || key === null || mailboxId === null || messageId === null) return null;
  const link = createMessageLink({ accountId, key, mailboxId, messageId });
  return parseMessageLink(link) === null ? null : link;
}
