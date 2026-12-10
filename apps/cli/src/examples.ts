interface Example {
  readonly command: string;
  readonly description: string;
}

/** Usage examples per operation, shown in each command's help. */
export const EXAMPLES: Readonly<Record<string, ReadonlyArray<Example>>> = {
  overview: [
    {
      command: "maildust overview",
      description: "Permissions, accounts, counts and custom folders",
    },
    {
      command: "maildust overview --mailboxes all",
      description: "Include all role and custom mailbox handles",
    },
  ],
  list: [
    { command: "maildust list", description: "The newest inbox conversations" },
    {
      command: "maildust list --place flagged --after 2026-11-01T00:00:00Z",
      description: "Flagged mail since November",
    },
    { command: "maildust list --cursor Kcjvy-ZMyZnE", description: "The next page" },
  ],
  search: [
    {
      command: "maildust search invoice --attachments",
      description: "Mail about invoices with files",
    },
    {
      command: "maildust search --attachments --after 2026-10-01T00:00:00Z",
      description: "Every conversation with files since October (no keyword needed)",
    },
    {
      command: "maildust search 'lease renewal' --after 2026-10-01T00:00:00Z --json",
      description: "As JSON, since October",
    },
  ],
  conversations: [
    { command: "maildust conversations c7k2mzq4wde", description: "Read one conversation" },
    {
      command: "maildust conversations c7k2mzq4wde c3pfvbfdtq4 --latest-only",
      description: "Read several conversations in one call",
    },
  ],
  message: [
    { command: "maildust message m4tq2xzn7ab --offset 8000", description: "Read on after a cut" },
    {
      command: "maildust message m4tq2xzn7ab --format html",
      description: "The HTML, when text is not enough",
    },
  ],
  attachment: [
    {
      command: "maildust attachment a2kq7vnx3df",
      description: "Save an attachment and print its path",
    },
  ],
  people: [{ command: "maildust people lena", description: "Find someone the owner writes to" }],
  update: [
    {
      command: "maildust update c7k2mzq4wde c3pfvbfdtq4 --action settle --dry-run",
      description: "Count what settling two conversations would change",
    },
    {
      command: "maildust update c7k2mzq4wde --action snooze --until 2026-12-08T09:00:00+04:00",
      description: "Snooze until Monday morning",
    },
    {
      command:
        "maildust list --json | jq -r '.conversations[].handle' | maildust update - --action read",
      description: "Mark a page read",
    },
  ],
  sweep: [
    {
      command: "maildust sweep c7k2mzq4wde --dry-run",
      description: "How much a sweep would settle",
    },
  ],
  unsubscribe: [
    {
      command: "maildust unsubscribe c7k2mzq4wde --dry-run",
      description: "Which way it would unsubscribe",
    },
  ],
  block: [{ command: "maildust block c7k2mzq4wde", description: "Block the sender" }],
  undo: [{ command: "maildust undo u5fj2kq7wxa", description: "Take back an earlier change" }],
  draft: [
    {
      command:
        "echo 'Thanks, signing it this week.' | maildust draft reply --conversation c7k2mzq4wde --body -",
      description: "Open a reply in Maildust for the owner to send",
    },
  ],
  send: [
    {
      command:
        "maildust send reply --conversation c7k2mzq4wde --body 'Thanks, **done**.' --format markdown --dry-run",
      description: "See who it would go to and the text",
    },
    {
      command:
        "maildust send new --to lena@example.com --subject Keys --body - --idempotency-key keys-1 < note.txt",
      description: "Send a new message once, even if retried",
    },
  ],
  sendStatus: [{ command: "maildust send-status s3ihve6fxv6", description: "How a send went" }],
  activity: [
    { command: "maildust activity", description: "What this connection did recently" },
    {
      command: "maildust activity --limit 50 --offset 50 --json",
      description: "Next 50 calls as JSON",
    },
  ],
  wait: [
    {
      command: "maildust wait --seconds 60",
      description: "Wait up to a minute for mail to change",
    },
    {
      command: "maildust wait --after m3kq7a.42 --json",
      description: "Hear of everything since the last wait's mark",
    },
    {
      command: "maildust wait --follow",
      description: "Print each change as a JSON line until stopped",
    },
  ],
  theme: [
    { command: "maildust theme guide", description: "How theme files work" },
    { command: "maildust theme list", description: "Every theme and the current choice" },
    { command: "maildust theme get --theme grove --json", description: "Read a theme file" },
    {
      command: "maildust theme publish --theme solarized --path /Users/me/solarized.json",
      description: "Publish a theme file",
    },
    {
      command: "maildust theme background --theme solarized --path /Users/me/waves.jpg",
      description: "Set a theme background image",
    },
    {
      command: "maildust theme choose --theme maildust --mode system",
      description: "Switch theme or restore the default",
    },
    { command: "maildust theme remove --theme solarized", description: "Delete a published theme" },
  ],
};
