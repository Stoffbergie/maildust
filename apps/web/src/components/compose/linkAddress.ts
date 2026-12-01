const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
const ALLOWED_SCHEMES = new Set(["http", "https", "mailto"]);
const EMAIL_ADDRESS = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/** What became of an address typed for a link. */
export type LinkAddress =
  | { readonly _tag: "empty" }
  | { readonly _tag: "refused" }
  | { readonly _tag: "link"; readonly href: string };

function startsWithScheme(address: string): string | null {
  const match = SCHEME.exec(address);
  if (match === null) return null;
  const afterColon = address.charAt(match[0].length);
  const isPort = /\d/.test(afterColon);
  if (isPort) return null;
  return match[1]?.toLowerCase() ?? null;
}

/**
 * An address typed or pasted for a link, as the link will carry it: a web address without a
 * scheme gets `https://`, an email address gets `mailto:`, and any scheme other than web and mail,
 * such as `javascript:`, is refused.
 */
export function linkAddressFrom(typed: string): LinkAddress {
  const address = typed.trim();
  if (address === "") return { _tag: "empty" };
  if (/\s/.test(address)) return { _tag: "refused" };
  const scheme = startsWithScheme(address);
  if (scheme !== null) {
    if (!ALLOWED_SCHEMES.has(scheme)) return { _tag: "refused" };
    return { _tag: "link", href: address };
  }
  if (EMAIL_ADDRESS.test(address)) return { _tag: "link", href: `mailto:${address}` };
  return { _tag: "link", href: `https://${address}` };
}
