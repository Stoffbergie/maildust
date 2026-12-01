import { PasteRule } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import type { Mark, MarkType, Node } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";

import { isAllowedLinkAddress, linkAddressFrom } from "./linkAddress";

const ENDS_WITH_SCHEME = /[a-z][a-z0-9+.-]*:\/*$/i;

function linkMarkOf(marks: ReadonlyArray<Mark>, linkType: MarkType): Mark | undefined {
  return marks.find((mark) => mark.type === linkType);
}

function carryAllowedAddresses(doc: Node, linkType: MarkType, tr: Transaction) {
  doc.descendants((node, position) => {
    if (!node.isText) return;
    const link = linkMarkOf(node.marks, linkType);
    if (link === undefined) return;
    const stored = String(link.attrs.href ?? "");
    const result = linkAddressFrom(stored);
    if (result._tag === "link" && result.href === stored) return;
    const to = position + node.nodeSize;
    tr.removeMark(position, to, linkType);
    if (result._tag === "link") {
      tr.addMark(position, to, linkType.create({ ...link.attrs, href: result.href }));
    }
  });
}

/**
 * Links in the composer go to web pages and email addresses only, however they arrive: typed,
 * pasted, pasted over selected text or parsed from pasted HTML. Every link carries its address in
 * full, as read by the URL parser; one with any other scheme is kept as plain text. A host found
 * right after a scheme the link reader does not know, such as the `example.com` of
 * `ftp://example.com`, is left alone rather than linked to the web.
 */
export const WebAndMailLink = Link.extend({
  addPasteRules() {
    const rules = this.parent?.() ?? [];
    return rules.map((rule) => {
      const find = rule.find;
      if (typeof find !== "function") return rule;
      return new PasteRule({
        find: (text, event) =>
          find(text, event)?.filter((match) => !ENDS_WITH_SCHEME.test(text.slice(0, match.index))),
        handler: rule.handler,
      });
    });
  },
  addProseMirrorPlugins() {
    const linkType = this.type;
    const carryAllowed = new Plugin({
      appendTransaction: (transactions, _oldState, state) => {
        if (!transactions.some((transaction) => transaction.docChanged)) return null;
        const tr = state.tr;
        carryAllowedAddresses(state.doc, linkType, tr);
        return tr.docChanged ? tr : null;
      },
    });
    return [...(this.parent?.() ?? []), carryAllowed];
  },
}).configure({
  openOnClick: false,
  autolink: true,
  defaultProtocol: "https",
  isAllowedUri: isAllowedLinkAddress,
  shouldAutoLink: isAllowedLinkAddress,
});
