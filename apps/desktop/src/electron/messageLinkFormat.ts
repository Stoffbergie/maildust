/**
 * Message links use their own scheme, never the app's `mailbridge:` one. `mailbridge://app` is
 * the privileged origin the UI is served from and is never handed to macOS, so no other app can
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
  readonly mailboxId: string | null;
  readonly messageId: string | null;
}

/**
 * `mailbridge-link://message?account=<account>&key=<Message-ID>&mailbox=<mailbox>&id=<message>`.
 * The account and the RFC Message-ID identify the message; mailbox and id only make finding it
 * fast and may be stale or left out.
 */
export function createMessageLink(target: MessageLinkFields): string {
  const url = new URL(`${MESSAGE_LINK_SCHEME}://${MESSAGE_LINK_HOST}`);
  url.searchParams.set("account", target.accountId);
  url.searchParams.set("key", target.key);
  if (target.mailboxId !== null) url.searchParams.set("mailbox", target.mailboxId);
  if (target.messageId !== null) url.searchParams.set("id", target.messageId);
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
  if (accountId === null || key === null) return null;
  return {
    accountId,
    key,
    mailboxId: readField(url, "mailbox"),
    messageId: readField(url, "id"),
  };
}
