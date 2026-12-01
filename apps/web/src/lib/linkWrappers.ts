/**
 * Services that wrap a message's links in an address of their own, carrying the real destination
 * inside it. Each entry says how to recognise its wrapper and how to read the destination out.
 * Only wrappers that carry the destination are listed: a click tracker whose destination is kept
 * on its server, such as Mimecast's `protect-*.mimecast.com/s/…`, cannot be read without asking
 * that server, which is never done, so its links stay as written.
 */
interface LinkWrapper {
  readonly name: string;
  readonly matches: (url: URL) => boolean;
  /** The destination as the wrapper carries it, before it is checked. */
  readonly destination: (url: URL) => string | null;
}

/** How many wrappers inside one another are unwrapped before the link is left as it is. */
const MAX_WRAPPER_DEPTH = 5;
/** Google's own hosts: `google.com`, a country's `google.de`, `google.co.uk` or `google.com.au`. */
const GOOGLE_HOST = /^(www\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

function hostIs(url: URL, host: string): boolean {
  return url.hostname === host || url.hostname.endsWith(`.${host}`);
}

function base64Text(encoded: string): string | null {
  try {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

/** Proofpoint URL Defense v2 writes `%` as `-` and `/` as `_` before percent-encoding. */
function proofpointV2(encoded: string): string | null {
  try {
    return decodeURIComponent(encoded.replace(/-/g, "%").replace(/_/g, "/"));
  } catch {
    return null;
  }
}

/**
 * Proofpoint URL Defense v3 keeps the address between `__` and `__;`, with each character it had
 * to take out written as `*` and the characters themselves, in order, as base64 after `;`. A
 * run of them (`**`) is written differently and is not read here.
 */
function proofpointV3(href: string): string | null {
  const match = /\/v3\/__(.+?)__;([A-Za-z0-9+/=_-]*)!!/.exec(href);
  if (match === null) return null;
  const [, address = "", replaced = ""] = match;
  if (address.includes("**")) return null;
  const characters = [...(base64Text(replaced) ?? "")];
  let next = 0;
  const restored = address.replace(/\*/g, () => characters[next++] ?? "\u0000");
  if (restored.includes("\u0000") || next !== characters.length) return null;
  return restored;
}

/** Mandrill keeps the address in `p`: base64 of JSON whose own `p` is JSON holding `url`. */
function mandrill(url: URL): string | null {
  const encoded = url.searchParams.get("p");
  if (encoded === null) return null;
  try {
    const outer = JSON.parse(base64Text(encoded) ?? "") as { p?: string };
    const inner = JSON.parse(outer.p ?? "") as { url?: string };
    return typeof inner.url === "string" ? inner.url : null;
  } catch {
    return null;
  }
}

export const LINK_WRAPPERS: ReadonlyArray<LinkWrapper> = [
  {
    name: "Outlook Safe Links",
    matches: (url) => hostIs(url, "safelinks.protection.outlook.com"),
    destination: (url) => url.searchParams.get("url"),
  },
  {
    name: "Google",
    matches: (url) => GOOGLE_HOST.test(url.hostname) && url.pathname === "/url",
    destination: (url) => url.searchParams.get("q") ?? url.searchParams.get("url"),
  },
  {
    name: "Proofpoint URL Defense v1",
    matches: (url) => hostIs(url, "urldefense.proofpoint.com") && url.pathname === "/v1/url",
    destination: (url) => url.searchParams.get("u"),
  },
  {
    name: "Proofpoint URL Defense v2",
    matches: (url) => hostIs(url, "urldefense.proofpoint.com") && url.pathname === "/v2/url",
    destination: (url) => proofpointV2(url.searchParams.get("u") ?? ""),
  },
  {
    name: "Proofpoint URL Defense v3",
    matches: (url) => hostIs(url, "urldefense.com") && url.pathname.startsWith("/v3/__"),
    destination: (url) => proofpointV3(url.href),
  },
  {
    name: "Barracuda Link Protection",
    matches: (url) => hostIs(url, "linkprotect.cudasvc.com") && url.pathname === "/url",
    destination: (url) => url.searchParams.get("a"),
  },
  {
    name: "LinkedIn",
    matches: (url) => hostIs(url, "linkedin.com") && url.pathname === "/redir/redirect",
    destination: (url) => url.searchParams.get("url"),
  },
  {
    name: "Facebook",
    matches: (url) =>
      (url.hostname === "l.facebook.com" || url.hostname === "lm.facebook.com") &&
      url.pathname === "/l.php",
    destination: (url) => url.searchParams.get("u"),
  },
  {
    name: "Slack",
    matches: (url) => url.hostname === "slack-redir.net" && url.pathname === "/link",
    destination: (url) => url.searchParams.get("url"),
  },
  {
    name: "Mandrill",
    matches: (url) => hostIs(url, "mandrillapp.com") && url.pathname.startsWith("/track/click/"),
    destination: mandrill,
  },
];

function webAddress(text: string | null): URL | null {
  if (text === null) return null;
  try {
    const url = new URL(text.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/** The wrapper a link is in, when it is one listed above. */
export function wrapperOf(href: string): string | null {
  const url = webAddress(href);
  if (url === null) return null;
  return LINK_WRAPPERS.find((wrapper) => wrapper.matches(url))?.name ?? null;
}

/**
 * Where a link really goes: the destination a wrapper carries, unwrapped through wrappers inside
 * one another, when every step reads cleanly to an http or https address. Anything else, a
 * wrapper that does not decode, a destination that is not a web address, or wrappers nested too
 * deep, leaves the link exactly as written. Text only: nothing is ever fetched to find out.
 */
export function linkDestination(href: string): string {
  let current = webAddress(href);
  if (current === null) return href;
  for (let depth = 0; depth < MAX_WRAPPER_DEPTH; depth += 1) {
    const url: URL = current;
    const wrapper = LINK_WRAPPERS.find((candidate) => candidate.matches(url));
    if (wrapper === undefined) return url.href === new URL(href).href ? href : url.href;
    const inner = webAddress(wrapper.destination(url));
    if (inner === null) return href;
    current = inner;
  }
  return href;
}
