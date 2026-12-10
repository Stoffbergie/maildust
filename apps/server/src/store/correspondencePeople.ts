import type { Greeting, PersonMatch, UsualCompanion } from "@maildust/contracts";

import { isoFromUnixSeconds } from "./messageRows.ts";

/** Messages to more people than this are announcements, not people working together. */
const MAX_PARTICIPANTS_TOGETHER = 15;
/** The greeting is the user's current habit: the most used among their latest greetings. */
const RECENT_GREETINGS = 5;
const DAY_SECONDS = 24 * 60 * 60;
const RECENCY_HALF_LIFE_DAYS = 90;
const RECIPIENT_TO = 0;
const INITIAL_BITSET_BYTES = 1_024;
const MAX_BITSET_ID = 16_000_000;

/** Compact membership set for non-negative integer message ids, falling back to a Set past the cap. */
export class IdBitset {
  private bytes = new Uint8Array(INITIAL_BITSET_BYTES);
  private overflow: Set<number> | null = null;

  has(id: number): boolean {
    if (!Number.isInteger(id) || id < 0 || id > MAX_BITSET_ID) {
      return this.overflow?.has(id) ?? false;
    }
    const byteIndex = id >>> 3;
    if (byteIndex >= this.bytes.length) return false;
    return ((this.bytes[byteIndex] ?? 0) & (1 << (id & 7))) !== 0;
  }

  add(id: number): void {
    if (!Number.isInteger(id) || id < 0 || id > MAX_BITSET_ID) {
      this.overflow ??= new Set();
      this.overflow.add(id);
      return;
    }
    const byteIndex = id >>> 3;
    if (byteIndex >= this.bytes.length) {
      let nextLength = this.bytes.length;
      while (nextLength <= byteIndex) nextLength *= 2;
      const grown = new Uint8Array(nextLength);
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[byteIndex] = (this.bytes[byteIndex] ?? 0) | (1 << (id & 7));
  }
}

interface Together {
  count: number;
  last: number;
}

interface GreetingUse {
  readonly text: string;
  readonly word: string;
  readonly name: string | null;
  readonly date: number;
}

/** Who appears on messages together, and how the user greets people, folded from the store. */
export interface PeopleIndex {
  readonly companions: Map<string, Map<string, Together>>;
  readonly companionMessages: IdBitset;
  /** Keyed by one address, or by several sorted and joined with spaces for a group. */
  readonly greetings: Map<string, Array<GreetingUse>>;
  readonly greetingMessages: IdBitset;
}

/** What the people index needs from the correspondence index. */
export interface KnownAddresses {
  readonly own: ReadonlyMap<string, unknown>;
  readonly addresses: ReadonlyMap<number, { readonly address: string; readonly name: string }>;
}

/** `[global id, sender row, recipient row, date, recipient type]`, type 0 for To and 1 for Cc. */
export type ParticipantRow = readonly [
  globalId: number,
  sender: number,
  recipient: number,
  date: number,
  type: number,
];

export interface PersonSummary {
  readonly address: string;
  readonly names: ReadonlyArray<string>;
  readonly sentCount: number;
  readonly lastSent: number;
  readonly receivedCount: number;
  readonly lastReceived: number;
}

export function makePeopleIndex(): PeopleIndex {
  return {
    companions: new Map(),
    companionMessages: new IdBitset(),
    greetings: new Map(),
    greetingMessages: new IdBitset(),
  };
}

interface Participants {
  readonly people: Set<string>;
  readonly to: Set<string>;
  sentByUser: boolean;
  date: number;
}

function groupByMessage(
  known: KnownAddresses,
  rows: ReadonlyArray<ParticipantRow>,
): Map<number, Participants> {
  const messages = new Map<number, Participants>();
  for (const [globalId, sender, recipient, date, type] of rows) {
    const senderAddress = known.addresses.get(sender)?.address;
    const recipientAddress = known.addresses.get(recipient)?.address;
    let entry = messages.get(globalId);
    if (entry === undefined) {
      entry = { people: new Set(), to: new Set(), sentByUser: false, date: date ?? 0 };
      messages.set(globalId, entry);
    }
    if (senderAddress !== undefined) {
      if (known.own.has(senderAddress)) entry.sentByUser = true;
      else entry.people.add(senderAddress);
    }
    if (recipientAddress !== undefined && !known.own.has(recipientAddress)) {
      entry.people.add(recipientAddress);
      if (type === RECIPIENT_TO) entry.to.add(recipientAddress);
    }
  }
  return messages;
}

function addTogether(people: PeopleIndex, person: string, other: string, date: number) {
  let others = people.companions.get(person);
  if (others === undefined) {
    others = new Map();
    people.companions.set(person, others);
  }
  const together = others.get(other) ?? { count: 0, last: 0 };
  together.count += 1;
  together.last = Math.max(together.last, date);
  others.set(other, together);
}

/** Counts every pair of people on the same message, each message once however many copies. */
export function foldCompanions(
  people: PeopleIndex,
  known: KnownAddresses,
  rows: ReadonlyArray<ParticipantRow>,
) {
  for (const [globalId, message] of groupByMessage(known, rows)) {
    if (people.companionMessages.has(globalId)) continue;
    people.companionMessages.add(globalId);
    const everyone = [...message.people];
    if (everyone.length < 2 || everyone.length > MAX_PARTICIPANTS_TOGETHER) continue;
    for (const person of everyone) {
      for (const other of everyone) {
        if (other !== person) addTogether(people, person, other, message.date);
      }
    }
  }
}

const GREETING_WORDS = [
  "good morning",
  "good afternoon",
  "good evening",
  "goeie môre",
  "goeiemôre",
  "goeie middag",
  "goeienaand",
  "morning",
  "môre",
  "hello",
  "hallo",
  "hiya",
  "howzit",
  "hey",
  "hoi",
  "hi",
  "dear",
  "beste",
  "liewe",
  "greetings",
];
const GREETING_START = new RegExp(
  `^(${GREETING_WORDS.map((word) => word.replace(/ /g, "\\s+")).join("|")})(?=[\\s,!]|$)`,
  "i",
);
const NAME_TOKEN = /^[\p{L}][\p{L}'’.-]{0,29}$/u;
const GROUP_WORDS = new Set([
  "all",
  "everyone",
  "team",
  "both",
  "guys",
  "folks",
  "y'all",
  "allemaal",
  "almal",
]);

function nameTokensOf(names: ReadonlyArray<string>): Set<string> {
  const tokens = new Set<string>();
  for (const name of names) {
    for (const token of name.toLowerCase().split(/[\s,]+/)) {
      if (token.length >= 2) tokens.add(token);
    }
  }
  return tokens;
}

/**
 * The greeting a message opens with, as written. A name counts when a comma or exclamation mark
 * closes it, or when it is one of the recipients' own names; otherwise only the word is kept.
 */
export function readGreeting(
  text: string,
  recipientNames: ReadonlySet<string>,
): Omit<GreetingUse, "date"> | null {
  const opening = text.trim().slice(0, 120);
  const word = GREETING_START.exec(opening)?.[1];
  if (word === undefined) return null;
  const rest = opening.slice(word.length);
  const punctuated = /^\s*,?\s*((?:[\p{L}][\p{L}'’.-]*\s*){1,3}?)\s*([,!])/u.exec(rest);
  if (punctuated !== null) {
    const name = (punctuated[1] ?? "").trim();
    const tokens = name.split(/\s+/);
    if (tokens.every((token) => NAME_TOKEN.test(token))) {
      const punctuation = punctuated[2] ?? ",";
      return { text: `${word} ${name}${punctuation}`, word, name };
    }
  }
  const bare = /^\s*([,!])/.exec(rest);
  if (bare !== null) return { text: `${word}${bare[1] ?? ","}`, word, name: null };
  const nextToken = /^\s+([\p{L}][\p{L}'’.-]*)/u.exec(rest)?.[1] ?? "";
  const lowered = nextToken.toLowerCase();
  if (recipientNames.has(lowered) || GROUP_WORDS.has(lowered)) {
    return { text: `${word} ${nextToken},`, word, name: nextToken };
  }
  return null;
}

export function groupKey(addresses: Iterable<string>): string {
  return [...new Set(addresses)].toSorted().join(" ");
}

/** Records how each sent message greets the people it was written to. */
export function foldGreetings(
  people: PeopleIndex,
  known: KnownAddresses,
  namesOf: (address: string) => ReadonlyArray<string>,
  rows: ReadonlyArray<ParticipantRow>,
  openings: ReadonlyMap<number, string>,
) {
  for (const [globalId, message] of groupByMessage(known, rows)) {
    if (!message.sentByUser || message.to.size === 0) continue;
    if (people.greetingMessages.has(globalId)) continue;
    const opening = openings.get(globalId);
    if (opening === undefined || opening.trim() === "") continue;
    people.greetingMessages.add(globalId);
    const names = nameTokensOf([...message.to].flatMap((address) => namesOf(address)));
    const greeting = readGreeting(opening, names);
    if (greeting === null) continue;
    const key = groupKey(message.to);
    const uses = people.greetings.get(key) ?? [];
    uses.push({ ...greeting, date: message.date });
    people.greetings.set(key, uses);
  }
}

export interface GreetedRecipient {
  readonly address: string;
  readonly name: string | null;
}

function draftNameTokens(recipients: ReadonlyArray<GreetedRecipient>): Set<string> {
  return nameTokensOf(
    recipients.flatMap((recipient) => (recipient.name === null ? [] : [recipient.name])),
  );
}

function namesSamePerson(name: string, tokens: ReadonlySet<string>): boolean {
  return name
    .toLowerCase()
    .split(/\s+/)
    .some((part) =>
      [...tokens].some(
        (token) => token === part || token.startsWith(part) || part.startsWith(token),
      ),
    );
}

/** A greeting fits the draft unless it names someone the draft's recipients are not. */
function fitsDraft(use: GreetingUse, tokens: ReadonlySet<string>): boolean {
  if (use.name === null || GROUP_WORDS.has(use.name.toLowerCase()) || tokens.size === 0)
    return true;
  return namesSamePerson(use.name, tokens);
}

/**
 * The user's current greeting for exactly these To recipients, or null with no clear habit. When
 * one address has been greeted by several names, as a shared inbox is, only a greeting naming the
 * draft's recipient is offered, and a greeting never names someone the draft's names do not.
 */
export function greetingFor(
  people: PeopleIndex,
  recipients: ReadonlyArray<GreetedRecipient>,
): Greeting | null {
  const uses = people.greetings.get(groupKey(recipients.map((recipient) => recipient.address)));
  if (uses === undefined || uses.length === 0) return null;
  const recent = uses.toSorted((left, right) => right.date - left.date).slice(0, RECENT_GREETINGS);
  const personalNames = new Set(
    recent.flatMap((use) =>
      use.name === null || GROUP_WORDS.has(use.name.toLowerCase()) ? [] : [use.name.toLowerCase()],
    ),
  );
  const tokens = draftNameTokens(recipients);
  const fitting = recent.filter((use) => fitsDraft(use, tokens));
  const pool =
    personalNames.size > 1
      ? fitting.filter((use) => use.name !== null && tokens.size > 0)
      : fitting;
  if (pool.length === 0) return null;
  const counts = new Map<string, number>();
  for (const use of pool) counts.set(use.text, (counts.get(use.text) ?? 0) + 1);
  const [bestText, bestCount] = [...counts].toSorted((left, right) => right[1] - left[1])[0] ?? [];
  if (bestText === undefined || bestCount === undefined) return null;
  const isGroup = recipients.length > 1;
  if (isGroup && bestCount * 2 <= pool.length) return null;
  const chosen = pool.find((use) => use.text === bestText);
  if (chosen === undefined) return null;
  return {
    text: chosen.text,
    word: chosen.word,
    name: chosen.name,
    timesUsed: uses.filter((use) => use.text === chosen.text).length,
    lastUsedAt: isoFromUnixSeconds(chosen.date),
  };
}

/** The people usually on messages with these recipients, most often together first. */
export function usualCompanions(
  people: PeopleIndex,
  recipients: ReadonlyArray<string>,
  exclude: ReadonlySet<string>,
  nameOf: (address: string) => string | null,
  limit: number,
): ReadonlyArray<UsualCompanion> {
  const scores = new Map<string, Together>();
  for (const recipient of recipients) {
    for (const [other, together] of people.companions.get(recipient) ?? []) {
      if (exclude.has(other)) continue;
      const total = scores.get(other) ?? { count: 0, last: 0 };
      total.count += together.count;
      total.last = Math.max(total.last, together.last);
      scores.set(other, total);
    }
  }
  return [...scores]
    .filter(([, together]) => together.count >= 2)
    .toSorted((left, right) => right[1].count - left[1].count || right[1].last - left[1].last)
    .slice(0, limit)
    .map(([address, together]) => ({
      address,
      name: nameOf(address),
      together: together.count,
      lastTogetherAt: isoFromUnixSeconds(together.last),
    }));
}

function recency(lastSeconds: number, nowSeconds: number): number {
  if (lastSeconds <= 0) return 0;
  const days = Math.max(0, nowSeconds - lastSeconds) / DAY_SECONDS;
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

function domainSuffixes(domain: string): ReadonlyArray<string> {
  if (domain === "") return [];
  const labels = domain.split(".");
  return labels.map((_, index) => labels.slice(index).join("."));
}

function matchesQuery(person: PersonSummary, terms: ReadonlyArray<string>): boolean {
  const atIndex = person.address.indexOf("@");
  const domain = atIndex === -1 ? "" : person.address.slice(atIndex + 1);
  const suffixes = domainSuffixes(domain);
  const words = [
    ...person.names.flatMap((name) => name.toLowerCase().split(/[\s,.'’()-]+/)),
    ...person.address.split(/[@._+-]/),
    person.address,
    ...suffixes,
    ...suffixes.map((suffix) => `@${suffix}`),
  ].filter((word) => word !== "");
  return terms.every((term) => words.some((word) => word.startsWith(term)));
}

const ROLE_ADDRESS =
  /^(no-?reply|do-?not-?reply|notifications?|mailer|bounces?|news(letter)?|info|marketing|updates?|alerts?)([-_.+].*)?@/i;

/**
 * People matching what was typed, ranked by how often and how recently the user wrote to them,
 * then by how often they wrote to the user. Automated senders the user never wrote to are left out.
 */
export function searchPeople(
  people: Iterable<PersonSummary>,
  query: string,
  nowSeconds: number,
  limit: number,
): ReadonlyArray<PersonMatch> {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== "");
  if (terms.length === 0) return [];
  const ranked: Array<{ readonly person: PersonSummary; sent: number; received: number }> = [];
  for (const person of people) {
    if (person.sentCount === 0 && ROLE_ADDRESS.test(person.address)) continue;
    if (!matchesQuery(person, terms)) continue;
    ranked.push({
      person,
      sent: person.sentCount * recency(person.lastSent, nowSeconds),
      received: person.receivedCount * recency(person.lastReceived, nowSeconds),
    });
  }
  return ranked
    .toSorted(
      (left, right) =>
        right.sent - left.sent ||
        right.received - left.received ||
        right.person.sentCount - left.person.sentCount ||
        right.person.receivedCount - left.person.receivedCount,
    )
    .slice(0, limit)
    .map(({ person }) => ({
      address: person.address,
      name: person.names[0] ?? null,
      sentCount: person.sentCount,
      lastSentAt: person.lastSent > 0 ? isoFromUnixSeconds(person.lastSent) : null,
      receivedCount: person.receivedCount,
      lastReceivedAt: person.lastReceived > 0 ? isoFromUnixSeconds(person.lastReceived) : null,
    }));
}
