/** Only the start of a message can become a snippet, so only the start is looked at. */
const HEAD_CHARACTERS = 3_000;
const MAX_BOILERPLATE_PASSES = 6;

const INVISIBLE_CHARACTERS = new RegExp(
  "\\u034f|\\u17b4|\\u17b5|[\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufeff\\uffa0]",
  "g",
);
const SPACES = new RegExp("[\\s\\u00a0\\u2000-\\u200a\\u202f\\u205f\\u3000]+", "g");
const MARKDOWN_HEADER = /^#{1,6}\s+/;
const EMOJI_SHORTCODE = /(^|\s):[a-z0-9_+-]{2,30}:(?=\s|$)/g;
const MARKDOWN_EMPHASIS = /(\*\*|__)(\S[^*_]*?\S|\S)\1/g;
const HTML_COMMENT = /<!--[\s\S]*?(-->|$)/g;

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
  `^(?:${GREETING_WORDS.map((word) => word.replace(/ /g, "\\s+")).join("|")})(?:\\s*,?\\s+${GREETING_NAME})?\\s*(?:[,!:]|\\.(?=\\s)|\\n)\\s*`,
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

function capitaliseFirst(text: string): string {
  const first = text.charAt(0);
  if (first.toLowerCase() === first.toUpperCase()) return text;
  return first.toUpperCase() + text.slice(1);
}

/**
 * The text a list row should show for a message: its first real sentence onwards, without a
 * "View in browser" line, a security banner, Markdown markup, invisible preheader filler or the
 * greeting. Takes a message's plain text or a stored summary; returns the original, collapsed,
 * whenever cleaning would leave nothing.
 */
export function snippetText(text: string): string {
  const head = text
    .slice(0, HEAD_CHARACTERS)
    .replace(INVISIBLE_CHARACTERS, "")
    .replace(HTML_COMMENT, " ");
  const lines = head
    .split(/\r?\n/)
    .map((line) => line.replace(SPACES, " ").trim())
    .filter((line) => line !== "");
  const original = lines.join(" ");
  const unmarked = lines
    .map((line) => line.replace(EMOJI_SHORTCODE, "$1").replace(MARKDOWN_EMPHASIS, "$2"))
    .join("\n");
  const withoutBoilerplate = withoutLeadingBoilerplate(unmarked);
  const cleaned = withoutGreeting(withoutBoilerplate).replace(SPACES, " ").trim();
  if (cleaned === "") return original;
  if (cleaned === original) return original;
  return capitaliseFirst(cleaned);
}
