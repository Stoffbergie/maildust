import type {
  MessageMainAction,
  MessageCode,
  MessageDetail,
  QuickActions,
} from "@mailbridge/contracts";

import { htmlToPlainText } from "../store/messageHtml.ts";

export interface QuickActionsInput {
  readonly subject: string;
  readonly text: string | null;
  readonly html: string | null;
}

/** Only the top of a message holds its code or its button; quoted history below never counts. */
const HEAD_CHARACTERS = 6_000;
const MAX_LABEL_LENGTH = 48;

const SUBJECT_CODE_WORDS =
  /\b(codes?|verification|verify|one[- ]?time|otp|passcode|password|pin|security|log ?in|sign[- ]?in|2fa|two[- ]factor|authenticat\w*|confirm\w*|kode|c[óo]digo|verificatie\w*|best[äa]tigungscode|sicherheitscode)\b/i;
const REPLY_OR_FORWARD = /^\s*(re|fwd?|fw|aw|wg|tr|sv|vs|antw)\s*(\[\d+\])?\s*:/i;
const CODE_LEAD =
  /(\b(your|the|this|verification|security|login|log-in|sign-in|confirmation|one-time|access|authentication|2fa|otp|temporary)\s+(code|pin|otp|passcode|password)\b([^.\n]{0,35}\b(is|was|are))?|\b(code|pin|otp|passcode|password)\s*(is|was)|\b(code|pin|otp|passcode|password)\s*[:：]|\b(use|enter|type|input)( this| the| following| your)?( verification| security| login| one-time)?( code| otp| pin| passcode)|\bcode\b[^.\n]{0,30}\bbelow)\s*[:：.-]?\s*$/i;
const CODE_TRAIL = /^\s*(is|as) (your|the)\b[^.\n]{0,40}\b(code|otp|pin|passcode|password)\b/i;
const NOT_A_CODE_NEAR =
  /\d ?%|\b(promo|coupon|discount|voucher|donation|reg(istration)?|company|vat|off your|save|sale|deal|dial|join by phone|meeting id|conference|phone|tel|fax|order|invoice|ref(erence)?|ticket|booking|tracking|account (number|no)|customer|member)\b/i;
const NOT_A_CODE_AFTER =
  /^\s*(%|off\b|am\b|pm\b|kb\b|mb\b|gb\b|items?\b|people\b|users?\b|days?\b|hours?\b|minutes?\b|years?\b|[.,]\d)/i;
const CURRENCY_BEFORE = /([$€£¥₹]|\b(r|usd|zar|eur|gbp))\s*$/i;
const CODE_LEAD_WINDOW = 40;
const NEGATIVE_WINDOW = 60;

const CODE_CANDIDATE =
  /(?<![\w.,:/#@'"`=+-])(\d{3}[ -]\d{3}|\d{4,8}|[A-Z]-\d{6}|(?=[A-Z0-9]{6,8}(?![\w-]))(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8})(?![\w/@'"`]|[.,:-]\d)/g;

interface CodeSighting {
  readonly value: string;
  readonly shown: string;
}

function lineAround(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? text.length : end).trim();
}

type SightingVerdict = "code" | "notACode" | "unclear";

/**
 * A sighting is a code only when the words right next to it say so ("Your code is", "is your
 * verification code"), or when it stands alone on its line in a message whose subject is about a
 * code. Next to a promotion, a dial-in number, an order or an amount it is not a code at all.
 */
function judgeSighting(
  text: string,
  index: number,
  shown: string,
  subjectSaysCode: boolean,
): SightingVerdict {
  const lead = text.slice(Math.max(0, index - CODE_LEAD_WINDOW), index);
  const nearby = text.slice(
    Math.max(0, index - NEGATIVE_WINDOW),
    index + shown.length + NEGATIVE_WINDOW,
  );
  const after = text.slice(index + shown.length, index + shown.length + CODE_LEAD_WINDOW);
  if (NOT_A_CODE_NEAR.test(nearby) || CURRENCY_BEFORE.test(lead) || NOT_A_CODE_AFTER.test(after)) {
    return "notACode";
  }
  if (/^(19|20)\d\d$/.test(shown)) return "notACode";
  if (CODE_LEAD.test(lead.replace(/\s+/g, " ")) || CODE_TRAIL.test(after)) return "code";
  if (subjectSaysCode && lineAround(text, index) === shown) return "code";
  return "unclear";
}

interface Sightings {
  readonly codes: ReadonlyArray<CodeSighting>;
  readonly vetoed: ReadonlySet<string>;
}

function normaliseCode(shown: string): string {
  return shown.replace(/[ ]/g, "").replace(/(?<=\d)-(?=\d)/g, "");
}

function codeSightings(text: string, subjectSaysCode: boolean): Sightings {
  const codes: Array<CodeSighting> = [];
  const vetoed = new Set<string>();
  for (const match of text.matchAll(CODE_CANDIDATE)) {
    const shown = match[0];
    const verdict = judgeSighting(text, match.index, shown, subjectSaysCode);
    if (verdict === "code") codes.push({ value: normaliseCode(shown), shown });
    if (verdict === "notACode") vetoed.add(normaliseCode(shown));
  }
  return { codes, vetoed };
}

/** The one code the message is about, or null when there is none or more than one. */
export function findCode(input: QuickActionsInput, plainText: string): MessageCode | null {
  if (REPLY_OR_FORWARD.test(input.subject)) return null;
  const subjectSaysCode = SUBJECT_CODE_WORDS.test(input.subject);
  const fromSubject = codeSightings(input.subject, false);
  const fromBody = codeSightings(plainText, subjectSaysCode);
  const vetoed = new Set([...fromSubject.vetoed, ...fromBody.vetoed]);
  const distinct = new Map<string, CodeSighting>();
  for (const sighting of [...fromSubject.codes, ...fromBody.codes]) {
    if (!vetoed.has(sighting.value)) distinct.set(sighting.value, sighting);
  }
  if (distinct.size !== 1) return null;
  const [only] = distinct.values();
  if (only === undefined) return null;
  return { value: only.value, shown: only.shown };
}

const ACTION_LABEL =
  /^(verify|confirm|activate|reset|set up|setup|change|create|choose|update) (my |your )?(email|e-mail|address|account|password|passcode|pin|subscription|identity|login|sign[- ]?in|device)\b|^(verify|confirm|activate)( now| it| here| me| account| email)?$|^(reset|set|change|create) (my |your |a )?(new )?password$|^(sign|log) ?in( now| to [\w .'’&-]{1,30})?$|^(accept|join|view|decline)( the)? (invitation|invite|meeting|team|workspace|project|organi[sz]ation|group|call)\b|^join( the)?( zoom| teams)? (meeting|call)( now| online)?$|^(view|see|open|download|review|check|track|pay|approve|sign|complete|show)( (and|&) sign)?( your| my| the| this| new)? (invoice|receipt|order|statement|bill|document|documents|contract|agreement|ticket|tickets|booking|reservation|itinerary|payment|pull request|issue|merge request|message|messages|comment|reply|post|delivery|package|parcel|shipment|quote|estimate|report|results?|request|application|offer|policy|claim|refund|return|purchase|subscription|plan|trip|boarding pass|e-?ticket|registration|setup|signup|sign-?up|profile|account|details|status|changes|on github|in [\w .'’&-]{1,24})\b|^(pay|pay now|rsvp|approve|review and sign|sign now|sign document|complete registration|finish setting up|track( my| your)? (order|package|parcel|shipment|delivery))$/i;
const NOT_AN_ACTION =
  /unsubscribe|preferences|privacy|terms|policy|help center|support|contact|view (it )?(in|on) (your )?(web )?browser|view online|on the web|web version|learn more|read more|app store|google play|download (the|our) app|facebook|twitter|instagram|linkedin|youtube|tiktok|manage|alerts|settings|opt out|report (spam|abuse)/i;
const BUTTON_STYLE = /background(-color)?\s*:|padding\s*:[^;]*\d|border-radius\s*:/i;
const BUTTON_CLASS = /\b(btn|button|cta)\b/i;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const TEXT_ACTION_LINE = /^([^:\n]{3,48}?)\s*[:\-–]?\s*<?(https?:\/\/[^\s>]+)>?\s*$/i;

interface ActionCandidate {
  readonly label: string;
  readonly url: string;
  readonly looksLikeButton: boolean;
}

function attributeOf(attributes: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(
    attributes,
  );
  if (match === null) return null;
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function cleanLabel(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/^[\s→›»>]+|[\s→›»>]+$/g, "")
    .trim();
}

function isWebUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function isActionLabel(label: string): boolean {
  return (
    label !== "" &&
    label.length <= MAX_LABEL_LENGTH &&
    ACTION_LABEL.test(label) &&
    !NOT_AN_ACTION.test(label)
  );
}

function htmlCandidates(html: string): ReadonlyArray<ActionCandidate> {
  const candidates: Array<ActionCandidate> = [];
  for (const [, attributes = "", inner = ""] of html
    .slice(0, HEAD_CHARACTERS * 4)
    .matchAll(ANCHOR)) {
    const url = attributeOf(attributes, "href")?.trim().replace(/&amp;/g, "&") ?? "";
    const label = cleanLabel(htmlToPlainText(inner));
    if (!isWebUrl(url) || NOT_AN_ACTION.test(url) || !isActionLabel(label)) continue;
    const innerStyle = /style\s*=\s*["'][^"']*/i.exec(inner)?.[0] ?? "";
    const looksLikeButton =
      BUTTON_STYLE.test(attributeOf(attributes, "style") ?? "") ||
      BUTTON_STYLE.test(innerStyle) ||
      BUTTON_CLASS.test(attributeOf(attributes, "class") ?? "");
    candidates.push({ label, url, looksLikeButton });
  }
  return candidates;
}

function textCandidates(text: string): ReadonlyArray<ActionCandidate> {
  const candidates: Array<ActionCandidate> = [];
  const lines = text.slice(0, HEAD_CHARACTERS).split("\n");
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    const sameLine = TEXT_ACTION_LINE.exec(line);
    if (sameLine !== null) {
      const label = cleanLabel(sameLine[1] ?? "");
      const url = sameLine[2] ?? "";
      if (isActionLabel(label) && isWebUrl(url) && !NOT_AN_ACTION.test(url)) {
        candidates.push({ label, url, looksLikeButton: false });
      }
      continue;
    }
    const next = lines[index + 1]?.trim().replace(/^<|>$/g, "") ?? "";
    const label = cleanLabel(line.replace(/[:\s]+$/, ""));
    if (isActionLabel(label) && isWebUrl(next) && !/\s/.test(next) && !NOT_AN_ACTION.test(next)) {
      candidates.push({ label, url: next, looksLikeButton: false });
    }
  }
  return candidates;
}

function labelKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z]/g, "");
}

/**
 * The single button the message is about. Several different actions with nothing to choose
 * between them, such as "Accept" and "Decline", give null.
 */
export function findAction(input: QuickActionsInput, plainText: string): MessageMainAction | null {
  const fromHtml = input.html === null ? [] : htmlCandidates(input.html);
  const candidates = fromHtml.length > 0 ? fromHtml : textCandidates(plainText);
  if (candidates.length === 0) return null;
  const buttons = candidates.filter((candidate) => candidate.looksLikeButton);
  const pool = buttons.length > 0 ? buttons : candidates;
  const kinds = new Set(pool.map((candidate) => labelKey(candidate.label)));
  const first = pool[0];
  if (first === undefined || kinds.size !== 1) return null;
  return { label: first.label, url: first.url };
}

/** The code and the main action link of a transactional message, each only when unambiguous. */
export function quickActionsOf(input: QuickActionsInput): QuickActions {
  const fromText = input.text?.trim() ?? "";
  const plainText = (fromText !== "" ? fromText : htmlToPlainText(input.html ?? "")).slice(
    0,
    HEAD_CHARACTERS,
  );
  return { code: findCode(input, plainText), action: findAction(input, plainText) };
}

/** Adds the message's code and main action to its detail when it has either. */
export function withQuickActions(detail: MessageDetail): MessageDetail {
  const quickActions = quickActionsOf({
    subject: detail.summary.subject,
    text: detail.body.text,
    html: detail.body.html,
  });
  if (quickActions.code === null && quickActions.action === null) return detail;
  return { ...detail, quickActions };
}
