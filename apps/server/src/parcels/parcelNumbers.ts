import type { MessageDetail, ParcelTracking } from "@mailbridge/contracts";

import { htmlToPlainText } from "../store/messageHtml.ts";

export interface ParcelInput {
  readonly subject: string;
  readonly text: string | null;
  readonly html: string | null;
  readonly fromAddress: string;
}

const HEAD_CHARACTERS = 20_000;
const CONTEXT_WINDOW = 160;
const CARRIER_WINDOW = 80;
const MAX_PARCELS = 5;

const SHIPPING_WORDS =
  /\b(track(ing)?|trace|shipment|shipped|shipping|parcel|package|consignment|waybill|delivery|delivered|courier|dispatched|out for delivery|zending|pakket|sendung|paket|colis|envío|pakkie|aflewering)\b/i;
const COURIER_SENDERS =
  /@([\w-]+\.)*(ups|fedex|usps|dhl|amazon|royalmail|postoffice|sapo|postnl|aramex|thecourierguy|parcelforce|evri|dpd|gls|auspost|canadapost)\.[a-z.]+$/i;

interface Pattern {
  readonly carrier: string;
  readonly expression: RegExp;
  readonly isValid: (number: string) => boolean;
  /**
   * Formats too plain to trust on their own also need the carrier's name right beside them, or
   * the message to come from the carrier itself.
   */
  readonly needsCarrierName: RegExp | null;
  readonly carrierSender: RegExp | null;
  readonly url: (number: string) => string;
}

function digitsOf(text: string): ReadonlyArray<number> {
  return [...text].map(Number);
}

/** UPS: `1Z`, then 15 characters and a check digit over them, letters counted by their offset. */
function isUpsNumber(number: string): boolean {
  const body = number.slice(2, 17);
  let sum = 0;
  for (const [index, character] of [...body].entries()) {
    const value = /\d/.test(character) ? Number(character) : (character.charCodeAt(0) - 63) % 10;
    sum += index % 2 === 1 ? value * 2 : value;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(number.slice(17));
}

function s10CheckDigit(remainder: number): number {
  if (remainder === 10) return 0;
  if (remainder === 11) return 5;
  return remainder;
}

/** UPU S10, used by every national post: 8 digits weighted 8,6,4,2,3,5,9,7, then a check digit. */
function isS10Number(number: string): boolean {
  const digits = digitsOf(number.slice(2, 10));
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const sum = digits.reduce((total, digit, index) => total + digit * (weights[index] ?? 0), 0);
  return s10CheckDigit(11 - (sum % 11)) === Number(number[10]);
}

/** Mod 10 with weights 3 and 1 from the right, as USPS IMpb and other GS1-style numbers use. */
function isMod10Number(number: string): boolean {
  const digits = digitsOf(number);
  const check = digits.at(-1);
  const body = digits.slice(0, -1).toReversed();
  const sum = body.reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** FedEx Express: 11 digits weighted 1,3,7 from the right, mod 11, then a check digit. */
function isFedExNumber(number: string): boolean {
  const digits = digitsOf(number);
  const check = digits.at(-1);
  const weights = [1, 3, 7];
  const body = digits.slice(0, -1).toReversed();
  const sum = body.reduce((total, digit, index) => total + digit * (weights[index % 3] ?? 0), 0);
  return (sum % 11) % 10 === check;
}

/** DHL Express: 9 digits mod 7, then a check digit. */
function isDhlNumber(number: string): boolean {
  return Number(number.slice(0, 9)) % 7 === Number(number[9]);
}

const S10_TRACKERS: Readonly<Record<string, { carrier: string; url: (number: string) => string }>> =
  {
    US: {
      carrier: "USPS",
      url: (number) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}`,
    },
    GB: {
      carrier: "Royal Mail",
      url: (number) => `https://www.royalmail.com/track-your-item#/tracking-results/${number}`,
    },
  };

function s10Tracker(number: string) {
  const known = S10_TRACKERS[number.slice(-2)];
  if (known !== undefined) return known;
  return { carrier: "Post", url: (value: string) => `https://t.17track.net/en#nums=${value}` };
}

const PATTERNS: ReadonlyArray<Pattern> = [
  {
    carrier: "UPS",
    expression: /\b1Z[0-9A-Z]{16}\b/g,
    isValid: isUpsNumber,
    needsCarrierName: null,
    carrierSender: null,
    url: (number) => `https://www.ups.com/track?tracknum=${number}`,
  },
  {
    carrier: "Amazon",
    expression: /\bTBA\d{12}\b/g,
    isValid: () => true,
    needsCarrierName: null,
    carrierSender: null,
    url: (number) => `https://track.amazon.com/tracking/${number}`,
  },
  {
    carrier: "USPS",
    expression: /\b9[2345]\d{18,20}\b/g,
    isValid: isMod10Number,
    needsCarrierName: null,
    carrierSender: null,
    url: (number) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}`,
  },
  {
    carrier: "Post",
    expression: /\b[A-Z]{2}\d{9}[A-Z]{2}\b/g,
    isValid: isS10Number,
    needsCarrierName: null,
    carrierSender: null,
    url: (number) => s10Tracker(number).url(number),
  },
  {
    carrier: "FedEx",
    expression: /\b\d{12}\b/g,
    isValid: isFedExNumber,
    needsCarrierName: /\bfed\s?ex\b/i,
    carrierSender: /@([\w-]+\.)*fedex\.com$/i,
    url: (number) => `https://www.fedex.com/fedextrack/?trknbr=${number}`,
  },
  {
    carrier: "DHL",
    expression: /\b\d{10}\b/g,
    isValid: isDhlNumber,
    needsCarrierName: /\bdhl\b/i,
    carrierSender: /@([\w-]+\.)*dhl\.[a-z.]+$/i,
    url: (number) =>
      `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${number}`,
  },
];

function carrierOf(pattern: Pattern, number: string): string {
  return pattern.carrier === "Post" ? s10Tracker(number).carrier : pattern.carrier;
}

/**
 * Courier tracking numbers in a message, each with its tracking page. A number counts only when
 * its format's check digit holds and shipping words or a courier sender back it up; plain-looking
 * FedEx and DHL numbers also need the carrier named right beside them.
 */
export function findParcels(input: ParcelInput): ReadonlyArray<ParcelTracking> {
  const fromText = input.text?.trim() ?? "";
  const body = (fromText !== "" ? fromText : htmlToPlainText(input.html ?? "")).slice(
    0,
    HEAD_CHARACTERS,
  );
  const text = `${input.subject}\n${body}`;
  const fromCourier = COURIER_SENDERS.test(input.fromAddress.trim());
  const found = new Map<string, ParcelTracking>();
  for (const pattern of PATTERNS) {
    for (const match of text.matchAll(pattern.expression)) {
      const number = match[0];
      if (found.has(number) || !pattern.isValid(number)) continue;
      const around = text.slice(
        Math.max(0, match.index - CONTEXT_WINDOW),
        match.index + number.length + CONTEXT_WINDOW,
      );
      if (!fromCourier && !SHIPPING_WORDS.test(around)) continue;
      const fromCarrier = pattern.carrierSender?.test(input.fromAddress.trim()) ?? false;
      if (pattern.needsCarrierName !== null && !fromCarrier) {
        const beside = text.slice(
          Math.max(0, match.index - CARRIER_WINDOW),
          match.index + number.length + CARRIER_WINDOW,
        );
        if (!pattern.needsCarrierName.test(beside) || !SHIPPING_WORDS.test(beside)) continue;
      }
      found.set(number, { carrier: carrierOf(pattern, number), number, url: pattern.url(number) });
    }
  }
  return [...found.values()].slice(0, MAX_PARCELS);
}

/** Adds the message's tracking numbers to its detail when it has any. */
export function withParcels(detail: MessageDetail): MessageDetail {
  const parcels = findParcels({
    subject: detail.summary.subject,
    text: detail.body.text,
    html: detail.body.html,
    fromAddress: detail.summary.from.address,
  });
  if (parcels.length === 0) return detail;
  return { ...detail, parcels };
}
