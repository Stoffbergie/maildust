/**
 * The elements theme CSS can select, by the `data-` attributes the app keeps stable for theme
 * files. The agent theme guide lists them from here.
 */
export const THEME_HOOKS = [
  { selector: "[data-panes]", what: "the sidebar, list and reader together" },
  { selector: "[data-sidebar]", what: "the sidebar" },
  { selector: "[data-list-pane]", what: "the conversation list" },
  { selector: "[data-conversation-row]", what: "each conversation in the list" },
  { selector: '[data-reader="open"]', what: "the reader showing a conversation; empty otherwise" },
  { selector: "[data-reader-subject]", what: "the open conversation's subject" },
  { selector: '[data-composer="open"]', what: "the composer while it is open" },
  { selector: "[data-palette-dialog]", what: "the command palette" },
  {
    selector: ':root[data-appearance="dark"]',
    what: "the whole app while it is dark; light otherwise",
  },
  { selector: ':root[data-theme="<id>"]', what: "the whole app while that theme is shown" },
] as const;
