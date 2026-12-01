const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const ALLOWED_SCHEME = /^(https?|mailto):/i;
const HOST_AND_PORT = /^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+):\d+([/?#]|$)/i;
const EMAIL_ADDRESS = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

/** What became of an address typed for a link. */
export type LinkAddress =
  | { readonly _tag: "empty" }
  | { readonly _tag: "refused" }
  | { readonly _tag: "link"; readonly href: string };

/**
 * An address typed or pasted for a link, as the link will carry it: a web address without a
 * scheme gets `https://`, an email address gets `mailto:`, and any scheme other than web and mail,
 * such as `javascript:`, is refused.
 */
export function linkAddressFrom(typed: string): LinkAddress {
  const address = typed.trim();
  if (address === "") return { _tag: "empty" };
  if (/\s/.test(address)) return { _tag: "refused" };
  if (ALLOWED_SCHEME.test(address)) return { _tag: "link", href: address };
  const isHostAndPort = HOST_AND_PORT.test(address);
  if (SCHEME.test(address) && !isHostAndPort) return { _tag: "refused" };
  if (EMAIL_ADDRESS.test(address)) return { _tag: "link", href: `mailto:${address}` };
  return { _tag: "link", href: `https://${address}` };
}

/** Whether a link may carry this address: web and mail only, whether typed, pasted or parsed. */
export function isAllowedLinkAddress(address: string): boolean {
  return linkAddressFrom(address)._tag === "link";
}
