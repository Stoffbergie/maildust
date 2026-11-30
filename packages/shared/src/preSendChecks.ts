import type { Address, CorrespondentHistory, ReplyKind } from "@mailbridge/contracts";

export type PreSendConcernKind =
  | "missingAttachment"
  | "greetingName"
  | "mentionedNotCopied"
  | "weekdayMismatch"
  | "placeholder"
  | "addressTypo"
  | "noReplyRecipient";

/** Something worth a second look before sending. Never a reason to block the send. */
export interface PreSendConcern {
  readonly kind: PreSendConcernKind;
  /** One short sentence for the user. */
  readonly message: string;
}

/** The parts of a draft the checks read. A compose `Draft` fits as it is. */
export interface PreSendDraft {
  readonly to: ReadonlyArray<Address>;
  readonly cc: ReadonlyArray<Address>;
  readonly bcc: ReadonlyArray<Address>;
  readonly subject: string;
  /** The plain text of the whole draft, quoted original and signature included. */
  readonly text: string;
  readonly attachments: ReadonlyArray<unknown>;
  readonly replyContext: { readonly kind: ReplyKind } | null;
}

export interface PreSendKnowledge {
  /** Identity history for the recipients, for the names they go by. */
  readonly correspondents: ReadonlyArray<CorrespondentHistory>;
  /** The signature compose inserted, so it is not read as new text. */
  readonly signature: string | null;
  /** When the draft is being sent, to place a date without a year. */
  readonly now: Date;
}

const QUOTE_HEADERS: ReadonlyArray<RegExp> = [
  /^(on|op|am|le|el|il|em|den|på)\b.{0,300}\b(wrote|geskryf|schreef|schrieb|a écrit|escribió|ha scritto|escreveu|skrev)\s*:?\s*$/i,
  /^-{2,}\s*(original message|oorspronklike boodskap|ursprüngliche nachricht|message d'origine|mensaje original|forwarded message|aangestuurde boodskap|weitergeleitete nachricht)\s*-{2,}/i,
  /^(begin forwarded message|anfang der weitergeleiteten nachricht|début du message réexpédié)\s*:/i,
  /^_{10,}\s*$/,
  /^(from|van|von|de|da):\s.+$/i,
];
const SENT_FROM_DEVICE =
  /^(sent from my|get outlook for|sent with|gestuur vanaf my|von meinem .* gesendet)\b/i;
const SIGN_OFF =
  /^(kind |warm |best |many |with |vriendelike |beste |mit freundlichen )?(regards|wishes|thanks|thank you|cheers|best|sincerely|groete|baie dankie|dankie|groetnis|liefde|love|thx|ta|mvg|grüße|gruesse|saludos|cordialement|bien à vous|ciao|xx+)[!,.]*$/i;

/**
 * The text the user wrote in this draft: everything above the quoted original and the signature,
 * without quoted lines.
 */
export function newTextOf(text: string, signature: string | null = null): string {
  let body = text.replace(/\r\n?/g, "\n");
  const trimmedSignature = signature?.trim() ?? "";
  if (trimmedSignature !== "") {
    const at = body.indexOf(trimmedSignature);
    if (at >= 0) body = body.slice(0, at);
  }
  const kept: Array<string> = [];
  const lines = body.split("\n");
  for (const [position, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (line === "--" || rawLine === "-- ") break;
    if (SENT_FROM_DEVICE.test(line)) break;
    const joined = `${line} ${lines[position + 1]?.trim() ?? ""}`;
    if (QUOTE_HEADERS.some((pattern) => pattern.test(line) || pattern.test(joined))) break;
    if (line.startsWith(">")) continue;
    kept.push(rawLine);
    if (SIGN_OFF.test(line) && kept.length > 1) break;
  }
  return kept.join("\n").trim();
}

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const ATTACHMENT_MENTIONS: ReadonlyArray<RegExp> = [
  /\b(i('ve| have)?|we('ve| have)?|i'm|we're) (also )?(attach(ed|ing)?|enclos(ed|ing))\b/i,
  /\b(please )?(find|see) (the )?(attached|enclosed|attachment)/i,
  /\b(attached|enclosed) (is|are|please find|you('ll| will) find|herewith)\b/i,
  /\b(the|my|an?) attach(ed|ment)\b(?!s? (you|they|he|she) sent)/i,
  /\b(here is|here's|heres) (the |a |my )?attach/i,
  /^attached\b/im,
  /\bpfa\b/i,
  /\b(aangeheg|aanhangsel|in die bylae|bygevoeg)\b/i,
  /\b(bijgevoegd|in de bijlage|als bijlage)\b/i,
  /\b(anbei|im anhang|angehängt|als anhang)\b/i,
  /\b(ci-joint|en pièce jointe|pièces? jointes?)\b/i,
  /\b(te adjunto|le adjunto|adjunto (el|la|los|las)|en (el )?adjunto|adjunta(mos)?)\b/i,
  /\b(em anexo|segue anexo|in allegato)\b/i,
];
const NOT_OUR_ATTACHMENT: ReadonlyArray<RegExp> = [
  /\b(your|their|his|her) attach/i,
  /\battach(ed|ment)s? (you|they|he|she) sent\b/i,
  /\b(no|without( an?| the)?|forgot( the| to)?|missing( the)?) attach/i,
  /\battached (a |the )?(link|url)/i,
  /\battached to\b/i,
  /\b(any|all|its) attachments\b/i,
  /\battachments? (are|is) (confidential|intended)/i,
  /\b(couldn'?t|can'?t|could not|cannot|unable to) open the attach/i,
  /\bthanks for (the|your) attach/i,
];

function mentionsAttachment(text: string): boolean {
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    if (!ATTACHMENT_MENTIONS.some((pattern) => pattern.test(sentence))) continue;
    if (NOT_OUR_ATTACHMENT.some((pattern) => pattern.test(sentence))) continue;
    return true;
  }
  return false;
}

const GREETING =
  /^(?:hi|hey|hello|hiya|heya|dear|morning|good (?:morning|afternoon|evening|day)|greetings|howzit|hallo|hoi|goeie(?:m[oô]re| middag| naand)|beste|liewe|geagte|hola|buenos d[ií]as|bonjour|salut|ciao|hej|moin|servus|liebe[rs]?|sehr geehrte[rs]?|ol[aá]|oi)\b[ ,]*([^,!.:;?\n—–]{1,40}?)\s*(?:[,!.:;?—–]|$)/i;
const TITLES = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "prof",
  "sir",
  "madam",
  "meneer",
  "mevrou",
  "mev",
  "mnr",
  "herr",
  "frau",
  "monsieur",
  "madame",
  "senor",
  "senora",
  "dear",
  "oom",
  "tannie",
  "aunt",
  "auntie",
  "uncle",
]);
const GROUP_WORDS = new Set([
  "all",
  "everyone",
  "everybody",
  "team",
  "there",
  "guys",
  "folks",
  "both",
  "you",
  "yall",
  "friends",
  "colleagues",
  "sirs",
  "gents",
  "ladies",
  "gentlemen",
  "mate",
  "mates",
  "again",
  "people",
  "crew",
  "fam",
  "family",
  "support",
  "sales",
  "admin",
  "accounts",
  "almal",
  "julle",
  "allemaal",
  "zusammen",
  "tous",
  "todos",
  "hr",
  "partners",
  "committee",
  "board",
  "parents",
  "neighbours",
  "neighbors",
  "class",
  "squad",
  "gang",
  "world",
  "sir/madam",
  "madam/sir",
  "to",
  "from",
  "the",
  "pa",
  "ma",
  "mom",
  "mum",
  "dad",
  "mother",
  "father",
  "ouma",
  "oupa",
  "granny",
  "gran",
  "grandma",
  "grandpa",
  "nana",
  "babe",
  "baby",
  "love",
  "liefie",
  "skat",
  "skattie",
  "darling",
  "honey",
  "hun",
  "sweetie",
  "lovely",
  "bro",
  "bru",
  "boet",
  "broer",
  "sus",
  "sis",
  "man",
  "dude",
  "buddy",
  "bud",
  "friend",
  "boss",
  "chief",
  "champ",
  "my",
  "ou",
  "maat",
  "china",
  "swaer",
]);
const ROLE_LOCAL_PARTS =
  /^(info|admin|hello|hi|hey|support|sales|office|contact|accounts?|billing|enquir(y|ies)|inquir(y|ies)|mail|reception|team|hr|careers|jobs|help|service|services|orders?|bookings?|reservations?|marketing|press|media|legal|finance|payroll|invoices?|noreply|no-reply|webmaster|postmaster|studio|design|events?|news|newsletter|welcome|members?|community|feedback|partners?|dev|ops|it|tech|security|privacy|compliance|operations|management|founders?|owner|manager|school|admissions|accounting|claims|returns|shop|store|team|general|enquiries|customer|customers|care|helpdesk|desk|ask|question|questions|applications?|recruitment|hiring|people|staff|all|everyone)$/i;
const ORGANISATION_WORDS =
  /\b(ltd|limited|inc|llc|pty|gmbh|bv|plc|corp|co|company|group|support|team|services|service|bank|store|shop|desk|office|customer|care|department|dept|accounts|sales|admin|info|hr|studio|agency|club|school|university|foundation|trust|association|society|council|municipality|clinic|hospital|hotel)\b/i;

const NICKNAMES: ReadonlyArray<ReadonlyArray<string>> = [
  ["robert", "rob", "bob", "bobby", "robbie"],
  ["william", "will", "bill", "billy", "liam", "willem", "wim"],
  ["elizabeth", "liz", "lizzie", "beth", "betty", "eliza", "elize", "lisa"],
  ["michael", "mike", "mick", "mikey", "michiel", "giel"],
  ["katherine", "catherine", "kathryn", "kate", "kat", "katie", "cathy", "kathy"],
  ["james", "jim", "jimmy", "jamie"],
  ["thomas", "tom", "tommy"],
  ["david", "dave", "davey"],
  ["christopher", "chris", "kit", "christo", "christoffel", "stoffel"],
  ["christine", "chris", "chrissie", "christina", "tina"],
  ["alexander", "alex", "sasha", "xander", "alexandra", "lexi"],
  ["samuel", "sam", "sammy", "samantha"],
  ["nicholas", "nick", "nicky", "nico", "nicolaas", "klaas"],
  ["matthew", "matt", "matthys", "thys"],
  ["daniel", "dan", "danny", "daan"],
  ["benjamin", "ben", "benny"],
  ["andrew", "andy", "drew", "andries", "dries"],
  ["anthony", "tony", "antonie", "anton"],
  ["stephen", "steven", "steve", "stef", "stefan", "stefanus", "fanie", "faan"],
  ["jennifer", "jen", "jenny", "jenna"],
  ["johanna", "jo", "hanna", "hannah", "anna"],
  ["peter", "pete", "pieter", "piet"],
  ["joseph", "joe", "joey", "josef", "sepp"],
  ["edward", "ed", "eddie", "ted", "teddy"],
  ["richard", "rich", "rick", "ricky", "dick", "richie"],
  ["gregory", "greg"],
  ["jeffrey", "jeff", "geoffrey", "geoff"],
  [
    "jonathan",
    "jon",
    "jonny",
    "john",
    "johnny",
    "jack",
    "johan",
    "johannes",
    "hans",
    "hansie",
    "jan",
  ],
  ["margaret", "maggie", "meg", "peggy", "greta", "margriet"],
  ["patrick", "pat", "paddy", "patricia", "trish", "patty"],
  ["timothy", "tim", "timmy"],
  ["frederick", "fred", "freddie", "frederik", "frikkie"],
  ["oliver", "ollie", "olly"],
  ["charles", "charlie", "chuck", "chas"],
  ["henry", "harry", "hank", "hendrik", "hennie", "henk"],
  ["theodore", "theo", "ted"],
  ["maximilian", "max", "maxwell"],
  ["nathan", "nate", "nathaniel"],
  ["zachary", "zach", "zack"],
  ["joshua", "josh"],
  ["jacob", "jake", "jacobus", "kobus", "koos", "jaco", "japie"],
  ["abigail", "abby", "abbie"],
  ["rebecca", "becky", "becca", "bex"],
  ["deborah", "debbie", "deb", "debs"],
  ["gabriel", "gabe", "gabriella", "gabby"],
  ["gerhard", "gerrie", "gert", "gerrit"],
  ["susan", "sue", "suzie", "susanna", "sanna"],
  ["victoria", "vicky", "tori"],
  ["jessica", "jess", "jessie"],
  ["kimberley", "kimberly", "kim"],
  ["philip", "phil", "flip", "philippus"],
  ["leonard", "leo", "len", "lenny"],
  ["francois", "frans", "franz", "francis", "frank"],
  ["marthinus", "martin", "tinus", "marty"],
  ["cornelius", "neels", "cornelis", "kees"],
  ["sarel", "sarie", "sarah", "sara"],
  ["adriaan", "adrian", "ade"],
  ["isabella", "isabel", "bella", "izzy"],
  ["dorothy", "dot", "dottie", "dorothea", "thea"],
  ["lawrence", "laurence", "larry", "laurie"],
  ["ronald", "ron", "ronnie"],
  ["donald", "don", "donnie"],
  ["kenneth", "ken", "kenny"],
  ["raymond", "ray"],
  ["eugene", "gene"],
  ["vincent", "vince", "vinnie"],
];

const NICKNAME_GROUPS = new Map<string, Set<number>>();
for (const [group, names] of NICKNAMES.entries()) {
  for (const name of names) {
    const groups = NICKNAME_GROUPS.get(name) ?? new Set<number>();
    groups.add(group);
    NICKNAME_GROUPS.set(name, groups);
  }
}

function sameNickname(left: string, right: string): boolean {
  const leftGroups = NICKNAME_GROUPS.get(left);
  const rightGroups = NICKNAME_GROUPS.get(right);
  if (leftGroups === undefined || rightGroups === undefined) return false;
  for (const group of leftGroups) if (rightGroups.has(group)) return true;
  return false;
}

function editDistanceAtMostOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  let edits = 0;
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    if (left[leftIndex] === right[rightIndex]) {
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) leftIndex += 1;
    else if (right.length > left.length) rightIndex += 1;
    else {
      leftIndex += 1;
      rightIndex += 1;
    }
  }
  return edits + (left.length - leftIndex) + (right.length - rightIndex) <= 1;
}

function nameTokens(name: string): ReadonlyArray<string> {
  return fold(name)
    .split(/[^\p{L}'-]+/u)
    .map((token) => token.replace(/^['-]+|['-]+$/g, ""))
    .filter((token) => token.length >= 2 && !TITLES.has(token));
}

function localPartTokens(address: string): ReadonlyArray<string> {
  const local = fold(address.split("@")[0] ?? "");
  if (ROLE_LOCAL_PARTS.test(local)) return [];
  return local.split(/[^a-z]+/).filter((token) => token.length >= 2);
}

interface RecipientNames {
  /** Name tokens from display names and the address. */
  readonly tokens: ReadonlyArray<string>;
  /** The address's local part, folded, to find a name run together with others. */
  readonly local: string;
  /** Whether anything about this recipient says what they are called. */
  readonly known: boolean;
}

function ownName(recipient: Address): string {
  const name = recipient.name ?? "";
  if (name.includes("@") || ORGANISATION_WORDS.test(name)) return "";
  return name;
}

function recipientNames(
  recipient: Address,
  history: CorrespondentHistory | undefined,
): RecipientNames {
  const displayNames = [recipient.name ?? "", ...(history?.names ?? [])].filter(
    (name) => !name.includes("@") && !ORGANISATION_WORDS.test(name),
  );
  const fromNames = displayNames.flatMap((name) => nameTokens(name));
  const fromAddress = localPartTokens(recipient.address);
  const firstAndLast =
    /^[a-z]{2,}[._-][a-z]{2,}$/.test(fold(recipient.address.split("@")[0] ?? "")) &&
    fromAddress.length === 2;
  const local = fold(recipient.address.split("@")[0] ?? "");
  return {
    tokens: [...fromNames, ...fromAddress],
    local,
    known: nameTokens(ownName(recipient)).length > 0 || firstAndLast,
  };
}

function nameMatches(greeted: string, names: RecipientNames): boolean {
  for (const token of names.tokens) {
    if (token === greeted) return true;
    if (greeted.length >= 3 && token.length >= 3) {
      if (token.startsWith(greeted) || greeted.startsWith(token)) return true;
    }
    if (sameNickname(greeted, token)) return true;
    if (greeted.length >= 5 && token.length >= 5 && editDistanceAtMostOne(greeted, token))
      return true;
  }
  return greeted.length >= 3 && names.local.includes(greeted);
}

function greetedNames(newText: string): ReadonlyArray<string> | null {
  const firstLine =
    newText
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "";
  const match = GREETING.exec(firstLine);
  if (match === null) return null;
  const phrase = match[1] ?? "";
  if (/\d|@|https?:|[[\]{}<>]/.test(phrase)) return null;
  const parts = phrase
    .split(/\s*(?:,|&|\band\b|\ben\b|\bund\b|\bet\b|\by\b|\+|\/)\s*/i)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  const names: Array<string> = [];
  for (const part of parts) {
    const words = part.split(/\s+/);
    if (words.length > 3) return null;
    const tokens = nameTokens(part);
    if (tokens.length === 0) continue;
    if (tokens.some((token) => GROUP_WORDS.has(token))) return null;
    const first = tokens[0];
    if (first !== undefined) names.push(first);
  }
  return names.length === 0 ? null : names;
}

function wordIn(text: string, word: string): boolean {
  return new RegExp(`(^|[^\\p{L}])${word}($|[^\\p{L}])`, "u").test(fold(text));
}

/**
 * Greets someone who is not a recipient. A name that appears in the quoted original is left
 * alone: replying to a shared address, people greet whoever signed the message.
 */
function greetingConcern(
  draft: PreSendDraft,
  newText: string,
  quoted: string,
  byAddress: ReadonlyMap<string, CorrespondentHistory>,
): PreSendConcern | null {
  const greeted = greetedNames(newText);
  if (greeted === null) return null;
  if (greeted.some((name) => wordIn(quoted, name))) return null;
  const recipients = [...draft.to, ...draft.cc, ...draft.bcc].map((recipient) =>
    recipientNames(recipient, byAddress.get(recipient.address.trim().toLowerCase())),
  );
  if (recipients.length === 0) return null;
  if (draft.to.length > 0 && recipients.slice(0, draft.to.length).some((names) => !names.known)) {
    return null;
  }
  for (const name of greeted) {
    if (recipients.some((names) => nameMatches(name, names))) continue;
    const shown = name.charAt(0).toUpperCase() + name.slice(1);
    return {
      kind: "greetingName",
      message: `The greeting names ${shown}, who is not a recipient.`,
    };
  }
  return null;
}

const COPY_MENTION =
  /(?:\b(?:cc'?(?:ing|ed|d)|cc’d|bcc'?(?:ing|ed|d)|copying in|copied in|looping in|looped in|loop in)\s+|^\+)(\p{Lu}[\p{L}'-]+)/gmu;
const NOT_NAMES = new Set([
  "the",
  "this",
  "our",
  "my",
  "your",
  "his",
  "her",
  "their",
  "everyone",
  "all",
  "team",
  "here",
  "both",
  "them",
  "him",
  "you",
  "us",
]);

function mentionedConcern(
  draft: PreSendDraft,
  newText: string,
  byAddress: ReadonlyMap<string, CorrespondentHistory>,
): PreSendConcern | null {
  const recipients = [...draft.to, ...draft.cc, ...draft.bcc].map((recipient) =>
    recipientNames(recipient, byAddress.get(recipient.address.trim().toLowerCase())),
  );
  for (const match of newText.matchAll(COPY_MENTION)) {
    const name = fold(match[1] ?? "");
    if (name.length < 2 || NOT_NAMES.has(name)) continue;
    if (recipients.some((names) => nameMatches(name, names))) continue;
    const shown = (match[1] ?? "").trim();
    return {
      kind: "mentionedNotCopied",
      message: `You mention copying in ${shown}, but ${shown} is not on this email.`,
    };
  }
  return null;
}

const WEEKDAYS: ReadonlyArray<ReadonlyArray<string>> = [
  ["sunday", "sun", "sondag", "zondag", "sonntag"],
  ["monday", "mon", "maandag", "montag"],
  ["tuesday", "tue", "tues", "dinsdag", "dienstag"],
  ["wednesday", "wed", "woensdag", "mittwoch"],
  ["thursday", "thu", "thur", "thurs", "donderdag", "donnerstag"],
  ["friday", "fri", "vrydag", "vrijdag", "freitag"],
  ["saturday", "sat", "saterdag", "zaterdag", "samstag"],
];
const MONTHS: ReadonlyArray<ReadonlyArray<string>> = [
  ["january", "jan", "januarie", "januari", "januar"],
  ["february", "feb", "februarie", "februari", "februar"],
  ["march", "mar", "maart", "märz", "maerz"],
  ["april", "apr"],
  ["may", "mei", "mai"],
  ["june", "jun", "junie", "juni"],
  ["july", "jul", "julie", "juli"],
  ["august", "aug", "augustus"],
  ["september", "sep", "sept"],
  ["october", "oct", "oktober", "okt"],
  ["november", "nov"],
  ["december", "dec", "desember", "dezember", "dez"],
];

function indexIn(groups: ReadonlyArray<ReadonlyArray<string>>, word: string): number {
  const folded = fold(word).replace(/\.$/, "");
  return groups.findIndex((names) => names.includes(folded));
}

const WEEKDAY_WORD =
  "(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day)?\\.?|sondag|maandag|dinsdag|woensdag|donderdag|vrydag|saterdag|zondag|vrijdag|zaterdag|sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag";
const MONTH_WORD = "[a-zäë]{3,10}\\.?";
const DAY_MONTH = new RegExp(
  `\\b(${WEEKDAY_WORD}),?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th|ste|de)?\\s+(?:of\\s+)?(${MONTH_WORD})(?:,?\\s+(\\d{4}))?`,
  "giu",
);
const MONTH_DAY = new RegExp(
  `\\b(${WEEKDAY_WORD}),?\\s+(${MONTH_WORD})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`,
  "giu",
);

/** The year a day and month without one most likely means: within a few months back or ahead. */
function likelyYear(month: number, day: number, now: Date): number {
  const year = now.getFullYear();
  const candidates = [year - 1, year, year + 1];
  let best = year;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = Date.UTC(candidate, month, day) - now.getTime();
    const weighted = distance < 0 ? -distance * 3 : distance;
    if (weighted < bestDistance) {
      best = candidate;
      bestDistance = weighted;
    }
  }
  return best;
}

function capitalised(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

const MILLIS_PER_DAY = 86_400_000;
/** 1 January 1970 was a Thursday. */
const EPOCH_WEEKDAY = 4;

function daysInMonth(year: number, month: number): number {
  return (Date.UTC(year, month + 1, 1) - Date.UTC(year, month, 1)) / MILLIS_PER_DAY;
}

function weekdayOf(year: number, month: number, day: number): number {
  const days = Math.floor(Date.UTC(year, month, day) / MILLIS_PER_DAY);
  return (((days + EPOCH_WEEKDAY) % 7) + 7) % 7;
}

function weekdayConcern(newText: string, now: Date): PreSendConcern | null {
  const found: Array<{ weekday: string; day: number; month: string; year: string | undefined }> =
    [];
  for (const match of newText.matchAll(DAY_MONTH)) {
    found.push({
      weekday: match[1] ?? "",
      day: Number(match[3]),
      month: match[4] ?? "",
      year: match[5],
    });
  }
  for (const match of newText.matchAll(MONTH_DAY)) {
    found.push({
      weekday: match[1] ?? "",
      day: Number(match[4]),
      month: match[3] ?? "",
      year: match[5],
    });
  }
  for (const mention of found) {
    const weekday = indexIn(WEEKDAYS, mention.weekday);
    const month = indexIn(MONTHS, mention.month);
    if (weekday < 0 || month < 0 || mention.day < 1 || mention.day > 31) continue;
    const year =
      mention.year === undefined ? likelyYear(month, mention.day, now) : Number(mention.year);
    if (mention.day > daysInMonth(year, month)) continue;
    const actualWeekday = weekdayOf(year, month, mention.day);
    if (actualWeekday === weekday) continue;
    const actual = WEEKDAYS[actualWeekday]?.[0] ?? "";
    return {
      kind: "weekdayMismatch",
      message: `${mention.day} ${capitalised(MONTHS[month]?.[0] ?? "")} ${year} is a ${capitalised(actual)}, not a ${mention.weekday.replace(/\.$/, "")}.`,
    };
  }
  return null;
}

const PLACEHOLDERS: ReadonlyArray<RegExp> = [
  /\[\s*(name|first ?name|last ?name|surname|company|client|date|time|your name|recipient|insert[^\]]{0,40}|xx+|tbc|tbd|todo|placeholder|link|url)\s*\]/i,
  /\{\{\s*[\w .]+\s*\}\}/,
  /<\s*insert[^>]{0,40}>/i,
  /\bXX{2,}\b/,
  /\bTODO\b/,
  /lorem ipsum/i,
];

function placeholderConcern(newText: string, subject: string): PreSendConcern | null {
  const text = `${subject}\n${newText}`;
  for (const pattern of PLACEHOLDERS) {
    const match = pattern.exec(text);
    if (match === null) continue;
    return {
      kind: "placeholder",
      message: `"${match[0].trim()}" looks like a placeholder left in.`,
    };
  }
  return null;
}

const POPULAR_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "hotmail.co.uk",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.co.uk",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
  "gmx.com",
  "gmx.de",
  "web.de",
  "mweb.co.za",
  "telkomsa.net",
  "webmail.co.za",
  "vodamail.co.za",
  "absamail.co.za",
  "icon.co.za",
];
const POPULAR_SET = new Set(POPULAR_DOMAINS);

function hasSwappedPair(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  const differences: Array<number> = [];
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) differences.push(index);
  }
  const [first, second] = differences;
  return (
    differences.length === 2 &&
    first !== undefined &&
    second === first + 1 &&
    left[first] === right[second] &&
    left[second] === right[first]
  );
}

function typoConcern(
  draft: PreSendDraft,
  byAddress: ReadonlyMap<string, CorrespondentHistory>,
): PreSendConcern | null {
  for (const recipient of [...draft.to, ...draft.cc, ...draft.bcc]) {
    const address = recipient.address.trim().toLowerCase();
    if ((byAddress.get(address)?.identities.length ?? 0) > 0) continue;
    const domain = address.split("@")[1] ?? "";
    if (domain.length < 7 || POPULAR_SET.has(domain)) continue;
    const intended = POPULAR_DOMAINS.find(
      (popular) =>
        popular.length >= 7 &&
        (editDistanceAtMostOne(domain, popular) || hasSwappedPair(domain, popular)),
    );
    if (intended === undefined) continue;
    return {
      kind: "addressTypo",
      message: `${domain} looks like a typo of ${intended}.`,
    };
  }
  return null;
}

const NO_REPLY =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|noreply[-_+.].*|.*[-_.+]noreply|mailer-daemon)$/i;

function noReplyConcern(draft: PreSendDraft): PreSendConcern | null {
  for (const recipient of [...draft.to, ...draft.cc]) {
    const local = recipient.address.split("@")[0] ?? "";
    if (!NO_REPLY.test(local)) continue;
    return {
      kind: "noReplyRecipient",
      message: `${recipient.address} does not read replies.`,
    };
  }
  return null;
}

/** Everything in the draft's text after the new text: the quoted original and the signature. */
function quotedPart(text: string, newText: string): string {
  const normalised = text.replace(/\r\n?/g, "\n");
  const at = newText === "" ? -1 : normalised.indexOf(newText);
  if (at < 0) return normalised;
  return normalised.slice(at + newText.length);
}

/**
 * Specific things worth a second look before sending, each in one short sentence. Only the text
 * the user wrote counts, not the quoted original or the signature. Never blocks a send.
 */
export function preSendConcerns(
  draft: PreSendDraft,
  knowledge: PreSendKnowledge,
): ReadonlyArray<PreSendConcern> {
  const newText = newTextOf(draft.text, knowledge.signature);
  const byAddress = new Map(
    knowledge.correspondents.map((entry) => [entry.address.trim().toLowerCase(), entry]),
  );
  const concerns: Array<PreSendConcern> = [];
  if (draft.attachments.length === 0) {
    const subjectMentions = draft.replyContext === null && mentionsAttachment(draft.subject);
    if (subjectMentions || mentionsAttachment(newText)) {
      concerns.push({
        kind: "missingAttachment",
        message: "You mention an attachment, but nothing is attached.",
      });
    }
  }
  const checks = [
    greetingConcern(draft, newText, quotedPart(draft.text, newText), byAddress),
    mentionedConcern(draft, newText, byAddress),
    weekdayConcern(newText, knowledge.now),
    placeholderConcern(newText, draft.replyContext === null ? draft.subject : ""),
    typoConcern(draft, byAddress),
    noReplyConcern(draft),
  ];
  for (const concern of checks) {
    if (concern !== null) concerns.push(concern);
  }
  return concerns;
}
