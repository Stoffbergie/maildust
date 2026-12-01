const EDGE_SPACE_AND_CONTROLS = /^[\s\u0000-\u001f\u007f]+|[\s\u0000-\u001f\u007f]+$/g;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HOST_AND_PORT = /^[a-z0-9-]+(\.[a-z0-9-]+)*:\d+([/?#]|$)/i;
const EMAIL_ADDRESS = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;
const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** What became of an address typed for a link. */
export type LinkAddress =
  | { readonly _tag: "empty" }
  | { readonly _tag: "refused" }
  | { readonly _tag: "link"; readonly href: string };

function withScheme(address: string): string {
  if (address.startsWith("//")) return `https:${address}`;
  const hasScheme = SCHEME.test(address) && !HOST_AND_PORT.test(address);
  if (hasScheme) return address;
  if (EMAIL_ADDRESS.test(address)) return `mailto:${address}`;
  return `https://${address}`;
}

function webOrMailHref(address: string): string | null {
  try {
    const url = new URL(address);
    if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
    const isWeb = url.protocol !== "mailto:";
    if (isWeb && url.hostname === "") return null;
    if (!isWeb && url.pathname === "") return null;
    return url.href;
  } catch {
    return null;
  }
}

/**
 * An address typed, pasted or parsed for a link, as the link will carry it: read as a URL and
 * written out in full. A web address without a scheme gets `https://`, as does one starting with
 * `//`; an email address gets `mailto:`; any scheme other than web and mail, such as `javascript:`,
 * is refused.
 */
export function linkAddressFrom(typed: string): LinkAddress {
  const address = typed.replace(EDGE_SPACE_AND_CONTROLS, "");
  if (address === "") return { _tag: "empty" };
  if (CONTROL_CHARACTER.test(address)) return { _tag: "refused" };
  const href = webOrMailHref(withScheme(address));
  if (href === null) return { _tag: "refused" };
  return { _tag: "link", href };
}

/** Whether a link may carry this address: web and mail only, whether typed, pasted or parsed. */
export function isAllowedLinkAddress(address: string): boolean {
  return linkAddressFrom(address)._tag === "link";
}
