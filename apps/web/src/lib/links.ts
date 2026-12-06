import type { Address } from "@maildust/contracts";

import { parseAddressList } from "./addresses";

export interface MailtoPrefill {
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
  readonly subject: string;
  readonly body: string;
}

/** RFC 6068 percent-decoding. A `+` stays a plus: it is common in addresses. */
function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Reads `mailto:a@b.c?cc=d@e.f&subject=Hi&body=Hello` into the fields of a new message. */
export function parseMailtoLink(href: string): MailtoPrefill | null {
  if (!/^mailto:/i.test(href)) return null;
  const rest = href.slice("mailto:".length);
  const queryStart = rest.indexOf("?");
  const recipients = decodePart(queryStart === -1 ? rest : rest.slice(0, queryStart));
  const query = queryStart === -1 ? "" : rest.slice(queryStart + 1);
  const fields = new Map<string, string>();
  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const separator = pair.indexOf("=");
    const name = (separator === -1 ? pair : pair.slice(0, separator)).toLowerCase();
    const value = separator === -1 ? "" : decodePart(pair.slice(separator + 1));
    fields.set(name, value);
  }
  return {
    to: parseAddressList([recipients, fields.get("to") ?? ""].join(",")),
    cc: parseAddressList(fields.get("cc") ?? ""),
    bcc: parseAddressList(fields.get("bcc") ?? ""),
    subject: fields.get("subject") ?? "",
    body: fields.get("body") ?? "",
  };
}

export function isWebLink(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

/**
 * Opens a web link from a message outside the app: in the default browser on the desktop, in a
 * new tab with no opener elsewhere. Nothing a message links to ever loads inside Maildust.
 */
export function openWebLink(href: string): void {
  if (!isWebLink(href)) return;
  const desktop = window.maildustDesktop;
  if (desktop !== undefined) {
    void desktop.openExternal(href);
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}
