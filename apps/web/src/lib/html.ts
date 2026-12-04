export { escapeHtml, quoteText, textToHtml } from "@maildust/shared/replyDraft";

export function htmlToText(html: string): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  for (const element of document.querySelectorAll("br")) element.replaceWith("\n");
  for (const element of document.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, blockquote")) {
    element.append("\n");
  }
  return (document.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}
