const DESIGNED_MARKERS = /bgcolor\s*=|background(-color)?\s*:|[^-]color\s*:/i;

/** True when a message's HTML sets colours of its own, so it was designed and not just written. */
export function isDesignedHtml(html: string): boolean {
  return DESIGNED_MARKERS.test(html);
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br>")}</p>`)
    .join("");
}

export function htmlToText(html: string): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  for (const element of document.querySelectorAll("br")) element.replaceWith("\n");
  for (const element of document.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, blockquote")) {
    element.append("\n");
  }
  return (document.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

export function quoteText(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
}
