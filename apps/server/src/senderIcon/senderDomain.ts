import { getDomain } from "tldts";

/**
 * Organisations whose domain hosts mail for the public, keyed by organisation domain without its
 * suffix where the provider spans many countries. Their logo says nothing about who wrote.
 */
const PUBLIC_PROVIDER_DOMAINS = new Set([
  "aol.com",
  "fastmail.com",
  "fastmail.fm",
  "gmail.com",
  "googlemail.com",
  "hey.com",
  "hushmail.com",
  "icloud.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "163.com",
  "126.com",
  "rocketmail.com",
  "tuta.io",
  "tutanota.com",
  "zoho.com",
  "zohomail.com",
]);
const PUBLIC_PROVIDER_NAMES = new Set([
  "gmx",
  "hotmail",
  "live",
  "outlook",
  "web",
  "yahoo",
  "yandex",
  "ymail",
  "mail",
]);

export interface SenderDomain {
  /** The domain after the `@`, lower case. */
  readonly host: string;
  /** The registrable domain, so `mail.example.co.uk` gives `example.co.uk`. */
  readonly organisation: string;
  /** True for Gmail, Outlook and the like, whose logo would be wrong for any one sender. */
  readonly isPublicProvider: boolean;
}

/** Where a sender's address lives, or null when it is not a usable internet address. */
export function senderDomainOf(address: string): SenderDomain | null {
  const at = address.lastIndexOf("@");
  if (at <= 0) return null;
  const host = address
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(host)) return null;
  const organisation = getDomain(host);
  if (organisation === null) return null;
  const name = organisation.slice(0, organisation.indexOf("."));
  const isPublicProvider =
    PUBLIC_PROVIDER_DOMAINS.has(organisation) || PUBLIC_PROVIDER_NAMES.has(name);
  return { host, organisation, isPublicProvider };
}
