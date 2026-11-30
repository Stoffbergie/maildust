const BLOCKS_TO_PARAGRAPHS = /<(\/?)(h[1-6]|pre|div|section|article|header|footer|td|th)\b[^>]*>/gi;
const DROPPED_TAGS =
  /<\/?(font|span|code|kbd|samp|tt|mark|small|big|sub|sup|table|tbody|thead|tfoot|tr|colgroup|col)\b[^>]*>/gi;
const STYLE_ATTRIBUTES =
  /\s(style|class|id|color|face|size|bgcolor|align|width|height|dir|lang)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const STYLE_BLOCKS = /<(style|script|meta|link|title)\b[^>]*>[\s\S]*?<\/\1>|<(meta|link)\b[^>]*>/gi;

/**
 * Pasted text takes the surrounding style: fonts, colours, sizes, headings and code formatting
 * from wherever it was copied are dropped, and bold, italics, links and lists stay. A link pasted
 * over selected text turns that text into the link, which the editor's link handling does.
 */
export function pasteInSurroundingStyle(html: string): string {
  return html
    .replace(STYLE_BLOCKS, "")
    .replace(BLOCKS_TO_PARAGRAPHS, "<$1p>")
    .replace(DROPPED_TAGS, "")
    .replace(STYLE_ATTRIBUTES, "");
}
