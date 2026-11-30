import type { UnsubscribeMethod, UnsubscribeOffer } from "@mailbridge/contracts";

const ONE_CLICK_POST = /list-unsubscribe\s*=\s*one-click/i;
const ADDRESS_PATTERN = /^[^\s@<>",;]+@[^\s@<>",;]+$/;
const DEFAULT_EMAIL_TEXT = "unsubscribe";
const UNSUBSCRIBE_WORDS =
  /unsubscribe|opt[\s-]?out|afmeld|uitschrijven|abmelden|abbestellen|d[ée]sabonner|d[ée]sinscri|darse de baja|cancelar (la )?suscripci|disiscriv|avregistrer|avsluta prenumeration/i;
const UNSUBSCRIBE_IN_URL = /unsub|opt-?out|optout|abmelden|afmeld/i;
const CONTEXT_BEFORE_LINK = 120;
const ANCHOR_PATTERN = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const HREF_PATTERN = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i;
const TEXT_URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;

/** The headers and body parts an offer is read from. */
export interface OfferSource {
  /** Raw header lines, as `Name: value`, possibly folded. */
  readonly headerLines: ReadonlyArray<string>;
  readonly fromAddress: string;
  readonly html: string | null;
  readonly text: string | null;
}

function headerValue(lines: ReadonlyArray<string>, name: string): string | null {
  const prefix = `${name.toLowerCase()}:`;
  for (const line of lines) {
    if (line.toLowerCase().startsWith(prefix)) {
      return line
        .slice(prefix.length)
        .replace(/\r?\n[ \t]+/g, " ")
        .trim();
    }
  }
  return null;
}

/** RFC 2369 wraps each URI in angle brackets; some senders leave them out. */
function headerUris(value: string): ReadonlyArray<string> {
  const bracketed = [...value.matchAll(/<\s*([^>]+?)\s*>/g)].map((match) => match[1] ?? "");
  const uris = bracketed.length > 0 ? bracketed : value.split(",");
  return uris.map((uri) => uri.replace(/\s+/g, "")).filter((uri) => uri !== "");
}

function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    return value;
  }
}

function parseWebUrl(uri: string): URL | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return url;
  } catch {
    return null;
  }
}

/** A `mailto:` URI's first address and the subject and body it asks for; other fields are ignored. */
function emailMethod(uri: string): UnsubscribeMethod | null {
  if (!/^mailto:/i.test(uri)) return null;
  const rest = uri.slice("mailto:".length);
  const queryStart = rest.indexOf("?");
  const addressPart = queryStart === -1 ? rest : rest.slice(0, queryStart);
  const address = decodeComponent(addressPart.split(",")[0] ?? "").trim();
  if (!ADDRESS_PATTERN.test(address)) return null;
  const fields = new Map<string, string>();
  if (queryStart !== -1) {
    for (const pair of rest.slice(queryStart + 1).split("&")) {
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      fields.set(
        pair.slice(0, separator).toLowerCase(),
        decodeComponent(pair.slice(separator + 1)),
      );
    }
  }
  const subject = fields.get("subject")?.trim() ?? "";
  const body = fields.get("body")?.trim() ?? "";
  return {
    _tag: "email",
    address,
    subject: subject === "" ? DEFAULT_EMAIL_TEXT : subject,
    body: body === "" ? DEFAULT_EMAIL_TEXT : body,
  };
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

function visibleText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The body's unsubscribe link: a link whose words say unsubscribe beats one whose address does,
 * which beats a "click here" right after the word.
 */
function bodyLinkFromHtml(html: string): string | null {
  let best: { readonly url: string; readonly rank: number } | null = null;
  for (const match of html.matchAll(ANCHOR_PATTERN)) {
    const hrefMatch = HREF_PATTERN.exec(match[1] ?? "");
    if (hrefMatch === null) continue;
    const href = decodeEntities(hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "").trim();
    const url = parseWebUrl(href);
    if (url === null) continue;
    const text = visibleText(match[2] ?? "");
    const before = visibleText(
      html.slice(Math.max(0, (match.index ?? 0) - CONTEXT_BEFORE_LINK * 4), match.index ?? 0),
    ).slice(-CONTEXT_BEFORE_LINK);
    let rank = 0;
    if (UNSUBSCRIBE_WORDS.test(text)) rank = 3;
    else if (UNSUBSCRIBE_IN_URL.test(url.pathname + url.search)) rank = 2;
    else if (UNSUBSCRIBE_WORDS.test(before) && text.length <= 40) rank = 1;
    if (rank > 0 && (best === null || rank > best.rank)) best = { url: url.toString(), rank };
  }
  return best?.url ?? null;
}

function bodyLinkFromText(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    if (!UNSUBSCRIBE_WORDS.test(line)) continue;
    for (const match of line.matchAll(TEXT_URL_PATTERN)) {
      const url = parseWebUrl(match[0]);
      if (url !== null) return url.toString();
    }
  }
  return null;
}

function listKeyOf(source: OfferSource): string {
  const listId = headerValue(source.headerLines, "list-id");
  if (listId !== null) {
    const bracketed = /<([^>]+)>/.exec(listId)?.[1] ?? listId;
    const id = bracketed.trim().toLowerCase();
    if (id !== "") return `list:${id}`;
  }
  return `sender:${source.fromAddress.trim().toLowerCase()}`;
}

/**
 * What a message offers for unsubscribing, best method first: RFC 8058 one-click, then an email to
 * the list, then the header's web page, then a link from the body. Null when it offers nothing.
 */
export function readUnsubscribeOffer(source: OfferSource): UnsubscribeOffer | null {
  const methods: Array<UnsubscribeMethod> = [];
  const header = headerValue(source.headerLines, "list-unsubscribe");
  const post = headerValue(source.headerLines, "list-unsubscribe-post") ?? "";
  const uris = header === null ? [] : headerUris(header);
  const webUrls = uris.flatMap((uri) => {
    const url = parseWebUrl(uri);
    return url === null ? [] : [url];
  });
  if (ONE_CLICK_POST.test(post)) {
    const secure = webUrls.find((url) => url.protocol === "https:");
    if (secure !== undefined) methods.push({ _tag: "oneClick", url: secure.toString() });
  }
  for (const uri of uris) {
    const email = emailMethod(uri);
    if (email !== null) {
      methods.push(email);
      break;
    }
  }
  const pageUrls = new Set<string>();
  for (const url of webUrls) {
    if (pageUrls.has(url.toString())) continue;
    pageUrls.add(url.toString());
    methods.push({ _tag: "page", url: url.toString(), source: "header" });
  }
  const bodyLink =
    (source.html === null ? null : bodyLinkFromHtml(source.html)) ??
    (source.text === null ? null : bodyLinkFromText(source.text));
  if (bodyLink !== null && !pageUrls.has(bodyLink)) {
    methods.push({ _tag: "page", url: bodyLink, source: "body" });
  }
  const first = methods[0];
  if (first === undefined) return null;
  return {
    methods,
    preferred: first._tag,
    listKey: listKeyOf(source),
    unsubscribedAt: null,
  };
}
