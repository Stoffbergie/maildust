import type { ParcelTracking } from "@mailbridge/contracts";

function escapeForPattern(character: string): string {
  return character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A tracking number as the message may have written it: spaces or dashes between characters. */
function numberPattern(number: string): string {
  return [...number.replace(/[\s-]/g, "")].map(escapeForPattern).join("[\\s-]?");
}

function parcelsPattern(parcels: ReadonlyArray<ParcelTracking>): RegExp | null {
  if (parcels.length === 0) return null;
  return new RegExp(`(${parcels.map((parcel) => numberPattern(parcel.number)).join("|")})`, "gi");
}

function compact(text: string): string {
  return text.replace(/[\s-]/g, "").toUpperCase();
}

function urlFor(parcels: ReadonlyArray<ParcelTracking>, written: string): string | null {
  const wanted = compact(written);
  return parcels.find((parcel) => compact(parcel.number) === wanted)?.url ?? null;
}

export interface TextPiece {
  readonly text: string;
  readonly url: string | null;
  /** Where the piece starts in the text. */
  readonly start: number;
}

/** Plain text cut into pieces, with each tracking number a piece carrying its tracking page. */
export function splitByParcels(
  text: string,
  parcels: ReadonlyArray<ParcelTracking>,
): ReadonlyArray<TextPiece> {
  const pattern = parcelsPattern(parcels);
  if (pattern === null) return [{ text, url: null, start: 0 }];
  const pieces: Array<TextPiece> = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    if (index > last) pieces.push({ text: text.slice(last, index), url: null, start: last });
    pieces.push({ text: match[0], url: urlFor(parcels, match[0]), start: index });
    last = index + match[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), url: null, start: last });
  return pieces;
}

/**
 * Turns every tracking number in a message's document into a link to its tracking page. Text
 * already inside a link is left alone.
 */
export function linkParcels(document: Document, parcels: ReadonlyArray<ParcelTracking>) {
  const pattern = parcelsPattern(parcels);
  const body = document.body;
  if (pattern === null || body === null) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const textNodes: Array<Text> = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest("a, style, script") !== null) continue;
    pattern.lastIndex = 0;
    if (pattern.test(node.textContent ?? "")) textNodes.push(node as Text);
  }
  for (const node of textNodes) {
    const fragment = document.createDocumentFragment();
    for (const piece of splitByParcels(node.textContent ?? "", parcels)) {
      if (piece.url === null) {
        fragment.append(piece.text);
        continue;
      }
      const link = document.createElement("a");
      link.href = piece.url;
      link.textContent = piece.text;
      link.dataset.parcel = "";
      fragment.append(link);
    }
    node.replaceWith(fragment);
  }
}
