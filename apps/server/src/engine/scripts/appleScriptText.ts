import type { ScriptMailbox } from "../MailScripting.ts";

const NAMED_ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

function isControlCharacter(codePoint: number): boolean {
  return codePoint < 0x20 || codePoint === 0x7f;
}

/**
 * Turns any text into one AppleScript string expression. Quotes, backslashes and line breaks are
 * escaped; other control characters are joined in with `character id`, and every other character,
 * including non-ASCII, is kept as is.
 */
export function quoteText(value: string): string {
  const pieces: Array<string> = [];
  let literal = "";
  for (const character of value) {
    const named = NAMED_ESCAPES[character];
    if (named !== undefined) {
      literal += named;
      continue;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    if (isControlCharacter(codePoint)) {
      pieces.push(`"${literal}"`, `(character id ${codePoint})`);
      literal = "";
      continue;
    }
    literal += character;
  }
  pieces.push(`"${literal}"`);
  return pieces.filter((piece) => piece !== '""' || pieces.length === 1).join(" & ");
}

/** Mail addresses nested mailboxes by their path joined with slashes, such as `[Gmail]/All Mail`. */
export function mailboxPathText(path: ReadonlyArray<string>): string {
  return path.join("/");
}

export function accountSpecifier(mailbox: ScriptMailbox): string {
  return `(first account whose id is ${quoteText(mailbox.accountId)})`;
}

/** `mailbox "<path>" of (first account whose id is "<uuid>")`, or just the mailbox when local. */
export function mailboxSpecifier(mailbox: ScriptMailbox): string {
  const name = `mailbox ${quoteText(mailboxPathText(mailbox.path))}`;
  if (mailbox.isLocal) return name;
  return `${name} of ${accountSpecifier(mailbox)}`;
}

/** Store message ids are row ids; anything else must never reach a script. */
export function isScriptableMessageId(messageId: string): boolean {
  return /^\d{1,18}$/.test(messageId);
}

/** `first message of mailbox "<path>" of (first account whose id is "<uuid>") whose id is <id>`. */
export function messageSpecifier(mailbox: ScriptMailbox, messageId: string): string {
  if (!isScriptableMessageId(messageId)) {
    throw new Error("A message id must be a row number before it goes into a script.");
  }
  return `first message of ${mailboxSpecifier(mailbox)} whose id is ${messageId}`;
}

export function lines(...parts: ReadonlyArray<string | ReadonlyArray<string>>): string {
  return parts.flat().join("\n");
}

export function indent(depth: number, text: ReadonlyArray<string>): ReadonlyArray<string> {
  return text.map((line) => `${"\t".repeat(depth)}${line}`);
}
