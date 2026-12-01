import { baseSubject } from "./subjectPrefix.ts";

/** Only the start of a message can become a snippet, so only the start is looked at. */
const HEAD_CHARACTERS = 3_000;
const MAX_BOILERPLATE_PASSES = 6;
const MAX_REPEATED_OPENING_WORDS = 12;
const MIN_REPEATED_OPENING_CHARACTERS = 10;
const MAX_ALT_TEXT_NAME_WORDS = 4;
const MIN_SUBJECT_CHARACTERS = 4;
/** Far longer than any real subject; a longer one is not looked for in the snippet. */
const MAX_SUBJECT_CHARACTERS = 400;

const INVISIBLE_CHARACTERS = new RegExp(
  "\\u034f|\\u17b4|\\u17b5|[\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufeff\\uffa0]",
  "g",
);
const UNJOINED_JOINER = new RegExp("\\u200d(?![^\\s\\u200d])|(?<![^\\s\\u200d])\\u200d", "g");
const SPACES = new RegExp("[\\s\\u00a0\\u2000-\\u200a\\u202f\\u205f\\u3000]+", "g");
const MARKDOWN_HEADER = /^#{1,6}\s+/;
const EMOJI_SHORTCODE = /(^|\s):[a-z0-9_+-]{2,30}:(?=\s|$)/g;
const MARKDOWN_EMPHASIS = /(\*\*|__)(\S[^*_]*?\S|\S)\1/g;
const HTML_COMMENT = /<!--[\s\S]*?(-->|$)/g;
const ALT_TEXT_OPENING = /^(avatar|profile picture|profile photo|photo|picture) of\s+/i;
const STRAY_INITIALS = /^\p{Lu}\p{Ll}?\p{Lu}?\s+/u;
const GITHUB_FOOTER = /—\s*reply to this email directly, view it on github[\s\S]*$/i;
const CALENDAR_FILE = /\.ics$/i;
const SEPARATORS_AFTER_SUBJECT = new RegExp(
  "^(?:[\\s\\p{M}:|·•–—]|\\u200d|[-.,](?=\\s|$|\\p{L}))*",
  "u",
);
const LONE_MARKS = new RegExp("^(?:\\p{M}|\\u200d)+", "u");
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const PART_OF_PREVIOUS_CHARACTER = new RegExp("^(?:\\p{M}|\\u200d)", "u");
const LOWERCASE_LETTER = /\p{Ll}/u;
const UPPERCASE_LETTER = /\p{Lu}/u;
const SENTENCE_END = /[.!?]/;

/**
 * Lines that are never what a message is about. Each pattern matches from the start of the text
 * and consumes the whole boilerplate sentence, so the rest of the line survives.
 */
const LEADING_BOILERPLATE: ReadonlyArray<RegExp> = [
  /^you don['’]?t often get e-?mail from \S+\.?\s*(learn why this is important\.?)?\s*(<[^>\s]*>|\S*aka\.ms\/\S*)?/i,
  /^(\[?(caution|external|warning)\]?:?\s*)(this (e-?mail|message) (originated|came|was sent) from outside[^.!]*[.!]?)?(\s*do not click[^.!]*[.!]?)?/i,
  /^(view|read|open|see)( this| the)?( e-?mail| message| newsletter| it)?( online| in (your |a )?(web )?browser| on the web| as a web ?page)[.!:]?\s*(<[^>\s]*>)?/i,
  /^((having )?trouble|problems?|can['’]?t see|unable to see|not displaying)[^.!?]{0,80}(view|see|display|read)[^.!?]{0,80}[.!?]?\s*((view|click|open)[^.!?]{0,60}[.!?]?)?\s*(<[^>\s]*>)?/i,
  /^(web version|online version|browser version|email not displaying correctly\??)[.!:|]?\s*(<[^>\s]*>)?/i,
  /^(to ensure (delivery|you receive)|please add|add) [^.!]{0,60} to your (address book|contacts|safe senders?( list)?)[^.!]{0,40}[.!]?/i,
  /^\[(image|img|logo|photo|icon)[^\]]{0,80}\]/i,
  /^<?https?:\/\/\S+>?/i,
  /^[-_=—–*~#.·•|]{4,}/,
  /^[-—–_=\s]*(##-?\s*)?(please )?(type your )?reply above this line\.?\s*-*#*/i,
];

const GREETING_WORDS = [
  "hi",
  "hii",
  "hiya",
  "hello",
  "hey",
  "heya",
  "dear",
  "greetings",
  "good morning",
  "good afternoon",
  "good evening",
  "good day",
  "morning",
  "evening",
  "hallo",
  "hoi",
  "beste",
  "liewe",
  "goeie môre",
  "goeiemôre",
  "goeie more",
  "goeiemore",
  "môre",
  "goeie middag",
  "goeienaand",
  "bonjour",
  "salut",
  "hola",
  "ciao",
  "hej",
  "moin",
  "guten tag",
  "sawubona",
  "dumela",
];

const GREETING_NAME = "(?:[^\\s,.!:;?]{1,30}(?:\\s+[^\\s,.!:;?]{1,30}){0,3})?";
const GREETING = new RegExp(
  `^(?:${GREETING_WORDS.map((word) => word.replace(/ /g, "\\s+")).join("|")})(?:(?:\\s?,)?\\s+${GREETING_NAME})?\\s*(?:[,!:]|\\.(?=\\s)|\\n)\\s*`,
  "i",
);
const PLEASANTRY =
  /^(i\s+)?(hope|trust)\s+(you('re| are)|this (e-?mail|message|note) finds you|all is well|your (week|day|weekend)|you (had|have) (a|had))[^.!?\n]{0,60}[.!?]+\s*/i;

function withoutLeadingBoilerplate(text: string): string {
  let remaining = text;
  for (let pass = 0; pass < MAX_BOILERPLATE_PASSES; pass += 1) {
    const before = remaining;
    remaining = remaining.replace(MARKDOWN_HEADER, "");
    for (const pattern of LEADING_BOILERPLATE) {
      remaining = remaining.replace(pattern, "").trimStart();
    }
    if (remaining === before) break;
  }
  return remaining;
}

function withoutGreeting(text: string): string {
  const afterGreeting = text.replace(GREETING, "");
  if (afterGreeting === text) return text;
  const afterPleasantry = afterGreeting.replace(PLEASANTRY, "");
  return afterPleasantry;
}

/** "invite.ics, Mail Attachment.ics": Mail's summary of a message that is only a calendar file. */
function namesOnlyCalendarFiles(snippet: string): boolean {
  if (snippet === "") return false;
  return snippet.split(",").every((name) => CALENDAR_FILE.test(name.trim()));
}

/** Whether the character at `index` continues a word: a letter or digit, or an accent on one. */
function continuesWord(text: string, index: number): boolean {
  const next = text.slice(index, index + 2);
  return WORD_CHARACTER.test(next.charAt(0)) || PART_OF_PREVIOUS_CHARACTER.test(next);
}

/**
 * Whether a word ends in `text` at `index`: before a space, punctuation or the end, or where a glued
 * heading runs on into a capital ("threadSimply", "Payment received.View receipt").
 */
function endsAtWordBoundary(text: string, index: number): boolean {
  if (!continuesWord(text, index)) return true;
  const previous = text.charAt(index - 1);
  const next = text.charAt(index);
  const gluedAfter = LOWERCASE_LETTER.test(previous) || SENTENCE_END.test(previous);
  return gluedAfter && UPPERCASE_LETTER.test(next);
}

/** Lowercase for comparing, one character for one, so positions in the result match the text. */
function comparable(text: string): string {
  let result = "";
  for (const character of text) {
    const lowered = character.toLowerCase();
    result += lowered.length === character.length ? lowered : character;
  }
  return result.replace(/[‘’]/g, "'");
}

function startsWithIgnoringCase(text: string, start: string): boolean {
  return comparable(text).startsWith(comparable(start));
}

/** "Avatar of Megan Towell Megan assigned…" becomes "Megan assigned…": a picture's alt text. */
function withoutAltText(text: string): string {
  const opening = ALT_TEXT_OPENING.exec(text);
  if (opening === null) return text;
  const words = text.slice(opening[0].length).split(" ");
  const firstName = words[0];
  if (firstName === undefined || firstName === "") return text;
  for (let nameWords = 1; nameWords <= MAX_ALT_TEXT_NAME_WORDS; nameWords += 1) {
    const rest = words.slice(nameWords).join(" ");
    if (rest.startsWith(`${firstName} `)) return rest;
  }
  return text;
}

/**
 * A heading said twice, as an HTML mail's title and again as its first line, sometimes with the
 * sender's initials between: "Megan replied to a thread MT Megan replied to a threadSimply…"
 * becomes "Megan replied to a thread Simply…".
 */
function withoutRepeatedOpening(text: string): string {
  const words = text.split(" ");
  const longest = Math.min(MAX_REPEATED_OPENING_WORDS, Math.floor(words.length / 2));
  for (let openingWords = longest; openingWords >= 2; openingWords -= 1) {
    const opening = words.slice(0, openingWords).join(" ");
    if (opening.length < MIN_REPEATED_OPENING_CHARACTERS) continue;
    const rest = words.slice(openingWords).join(" ");
    const restWithoutInitials = rest.replace(STRAY_INITIALS, "");
    for (const candidate of [rest, restWithoutInitials]) {
      if (!startsWithIgnoringCase(candidate, opening)) continue;
      if (!endsAtWordBoundary(candidate, opening.length)) continue;
      const after = candidate.slice(opening.length).trimStart();
      if (after === "") return opening;
      return `${opening} ${after}`;
    }
  }
  return text;
}

/** "and entered into our system" carries on the sentence the subject started. */
function continuesSentence(text: string): boolean {
  const first = text.charAt(0);
  return first !== first.toUpperCase();
}

/**
 * The snippet without the subject at its start, or empty when it only repeats the subject. A
 * subject that opens a longer sentence stays, so the snippet never starts mid-sentence.
 */
function withoutSubject(snippet: string, subject: string): string {
  if (subject.length > MAX_SUBJECT_CHARACTERS) return snippet;
  const whole = subject.replace(SPACES, " ").trim();
  const candidates = [whole, baseSubject(whole)].filter((candidate) => candidate !== "");
  if (candidates.some((candidate) => comparable(candidate) === comparable(snippet))) return "";
  for (const candidate of candidates) {
    if (candidate.length < MIN_SUBJECT_CHARACTERS) continue;
    if (!startsWithIgnoringCase(snippet, candidate)) continue;
    if (continuesWord(snippet, candidate.length)) continue;
    const rest = snippet.slice(candidate.length).replace(SEPARATORS_AFTER_SUBJECT, "");
    if (continuesSentence(rest)) return snippet;
    return rest;
  }
  return snippet;
}

function capitaliseFirst(text: string): string {
  const first = text.charAt(0);
  const upper = first.toUpperCase();
  if (upper === first || upper.length !== first.length) return text;
  return upper + text.slice(1);
}

/**
 * The text a list row should show for a message: its first real sentence onwards, without a
 * "View in browser" line, a security banner, Markdown markup, invisible preheader filler, the
 * greeting, a picture's alt text, a heading said twice or GitHub's reply footer. Takes a message's
 * plain text or a stored summary; returns the original, collapsed, whenever cleaning would leave
 * nothing.
 */
export function snippetText(text: string): string {
  const head = text
    .slice(0, HEAD_CHARACTERS)
    .replace(INVISIBLE_CHARACTERS, "")
    .replace(UNJOINED_JOINER, "")
    .replace(HTML_COMMENT, " ");
  const lines = head
    .split(/\r?\n/)
    .map((line) => line.replace(SPACES, " ").trim())
    .filter((line) => line !== "");
  const original = lines.join(" ");
  const unmarked = lines
    .map((line) =>
      line.replace(EMOJI_SHORTCODE, "$1").replace(MARKDOWN_EMPHASIS, "$2").replace(SPACES, " "),
    )
    .join("\n");
  const withoutBoilerplate = withoutLeadingBoilerplate(unmarked);
  const withoutGreetingText = withoutGreeting(withoutBoilerplate).replace(SPACES, " ").trim();
  const cleaned = withoutRepeatedOpening(withoutAltText(withoutGreetingText))
    .replace(GITHUB_FOOTER, "")
    .trim();
  if (cleaned === "") return original;
  if (cleaned === original) return original;
  return capitaliseFirst(cleaned);
}

/**
 * The snippet a list row shows: `snippetText` without what the row already says. A subject at its
 * start goes, and so does a snippet that only repeats the subject or names a calendar file.
 */
export function rowSnippet(text: string, subject: string): string {
  const snippet = snippetText(text);
  if (namesOnlyCalendarFiles(snippet)) return "";
  return withoutSubject(snippet, subject).replace(LONE_MARKS, "");
}
