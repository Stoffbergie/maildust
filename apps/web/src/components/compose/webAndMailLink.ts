import { PasteRule } from "@tiptap/core";
import Link from "@tiptap/extension-link";

import { isAllowedLinkAddress } from "./linkAddress";

const ENDS_WITH_SCHEME = /[a-z][a-z0-9+.-]*:\/*$/i;

/**
 * Links in the composer go to web pages and email addresses only, however they arrive: typed,
 * pasted, pasted over selected text or parsed from pasted HTML. A link with any other scheme is
 * kept as plain text. A host found right after a scheme the link reader does not know, such as
 * the `files.example.com` of `ftp://files.example.com`, is left alone rather than linked to the web.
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
}).configure({
  openOnClick: false,
  autolink: true,
  defaultProtocol: "https",
  isAllowedUri: isAllowedLinkAddress,
  shouldAutoLink: isAllowedLinkAddress,
});
