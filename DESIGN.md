---
name: Mailbridge
description: A quiet three-pane mail client on one dark ground, keyboard first, with nothing on screen that has no job.
colors:
  ground: "#0E0F10"
  soft-fill: "#17191B"
  faint-fill: "#131416"
  hairline: "#1B1D1F"
  hairline-strong: "#24272A"
  text-primary: "#ECEAE4"
  text-read: "#C9C7C1"
  text-body: "#D8D6D0"
  icon: "#A9ABAD"
  text-secondary: "#8C8F93"
  text-muted: "#7A7D81"
  row-sender-read: "#9DA0A3"
  row-quiet: "#7F8286"
  amber: "#F2A93B"
  composer: "#131517"
  composer-border: "#26292C"
  composer-divider: "#1F2225"
  chip: "#1D2023"
  send: "#26292D"
  popover: "#191B1E"
  popover-border: "#2C2F33"
  popover-chosen: "#23262A"
  danger: "#E8806F"
  light-ground: "#FCFCFB"
  light-soft-fill: "#F0F0EE"
  light-hairline: "#EBEBE8"
  light-text-primary: "#17181A"
  light-text-secondary: "#5F6266"
  light-amber-text: "#9C5C00"
typography:
  list-title:
    fontFamily: Hanken Grotesk
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.01em
  subject:
    fontFamily: Hanken Grotesk
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.015em
  body:
    fontFamily: Hanken Grotesk
    fontSize: 15px
    fontWeight: 400
    lineHeight: 25px
  ui:
    fontFamily: Hanken Grotesk
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  row:
    fontFamily: Hanken Grotesk
    fontSize: 14px
    fontWeight: 400
    lineHeight: 18px
  meta:
    fontFamily: Hanken Grotesk
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
  label:
    fontFamily: Hanken Grotesk
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
rounded:
  row: 8px
  button: 7px
  popover: 10px
  composer: 14px
  chip: 9999px
spacing:
  sidebar: 208px
  list: 404px
  top-line: 56px
  list-header: 60px
  row: 52px
  reader-margin: 44px
  actions-margin: 36px
  composer-width: 760px
  composer-top: 104px
  field-row: 48px
  toolbar: 56px
components:
  icon-button:
    size: 32px
    rounded: "{rounded.button}"
    textColor: "{colors.icon}"
  list-row-open:
    backgroundColor: "{colors.soft-fill}"
    rounded: "{rounded.row}"
    height: 52px
    padding: 0 14px
  place-row-active:
    backgroundColor: "{colors.soft-fill}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.row}"
    height: 34px
    padding: 0 12px
  send-button:
    backgroundColor: "{colors.send}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.button}"
    height: 32px
    padding: 0 14px 0 12px
  recipient-chip:
    backgroundColor: "{colors.chip}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.chip}"
    height: 28px
    padding: 0 10px 0 4px
  attachment-chip:
    backgroundColor: "{colors.soft-fill}"
    textColor: "{colors.text-body}"
    rounded: "{rounded.row}"
    height: 36px
    padding: 0 14px 0 11px
  from-option-chosen:
    backgroundColor: "{colors.popover-chosen}"
    rounded: "{rounded.button}"
    height: 38px
    padding: 0 10px 0 12px
---

# Design System: Mailbridge

## Overview

The owner designed this interface round by round. It is a mail client for one person who lives on the keyboard and reads mail from several accounts all day. The feeling is minimal but not underbaked: three panes on one dark ground, separated only by hairlines, with type doing the work that boxes and colour do elsewhere.

Sidebar, list and message are always on screen. A message is always open; the only time the message pane is empty is when the place is truly empty. The sidebar folds away with its toggle or M, and the choice is remembered.

Every action has a key, and no key is printed anywhere: not on buttons, not in tooltips, not in the command palette. The shortcuts reference opens only when asked for from the command palette.

The source of truth for exact values is `apps/web/src/index.css`: colours and type steps are theme tokens there, and components use them by name (`bg-soft`, `text-secondary`, `text-title`, `h-row`, `w-list`). Do not scatter literal values through components.

## Colors

Amber is the only colour. Everything else is one ground, two fills, two hairlines and a ladder of text steps.

### Primary

- **Amber** (`#F2A93B`): a flag, the Inbox count. Nothing else, ever. In the light theme the Inbox count uses a darker amber (`#9C5C00`) so the text keeps 4.5:1.

### Neutral

- **Ground** (`#0E0F10`): the window and all three panes.
- **Soft fill** (`#17191B`): the open conversation, the active place, an attachment chip, a search chip.
- **Faint fill** (`#131416`): hover on a row, and the keyboard's row while picking several.
- **Hairline** (`#1B1D1F`) between panes and under the earlier-message line; **strong hairline** (`#24272A`) for quotes and inputs.
- **Text ladder**: primary `#ECEAE4`, read sender and subject `#C9C7C1`, message body `#D8D6D0`, icons and secondary labels `#A9ABAD`, snippets, times and addresses `#8C8F93`, muted section label and quiet counts `#7A7D81` (the drawn `#6E7175` lifted to clear 4.5:1 on the ground). A read row's sender is `#9DA0A3`, and its subject and time, and every row's thread count, are `#7F8286` (the drawn `#7C7F83` lifted to clear 4.5:1 on the soft fill); light: `#56595D` and `#686B6F`.
- **Surfaces over the app**: the composer, command palette and shortcuts window are `#131517` with a `#26292C` border; field dividers `#1F2225`; chips and the active format `#1D2023`; the Send button `#26292D`; the From list, menus, tooltips and toasts `#191B1E` with a `#2C2F33` border and `#23262A` for the chosen row.
- **Danger** (`#E8806F` dark, `#B2382A` light): only for an address that is not valid and for words saying why a message cannot go. It is not decoration.

### Named Rules

**The One Colour Rule.** Amber means unread or flagged. A second hue appears only inside sender icons (their own muted tints, or a real picture) and in the danger words of a send problem.

**The Light Theme Rule.** Light was derived, not drawn: the same structure with the ground `#FCFCFB`, soft fill `#F0F0EE`, hairline `#EBEBE8`, primary text `#17181A` and secondary `#5F6266`. Every text step keeps 4.5:1. The theme follows the system setting and is applied by CSS before first paint.

## Typography

**Family:** Hanken Grotesk, variable, self-hosted from `@fontsource-variable/hanken-grotesk`. Message bodies written by hand are set in it too, inside the message frame. A designed message is re-set in the theme: its page becomes the ground, its panels the soft fills, its grey text the text steps and its stock fonts this family, while brand colours, buttons, pictures and chosen fonts stay the sender's. "Show original colours" shows it as sent, on paper.

Times and counts use tabular numerals (`tabular`). Nothing is smaller than 13px except monograms and a row's time and thread count.

### Hierarchy

- **List title** (600, 22/28, -0.01em): the place name. While searching, the query takes its place at the same size.
- **Subject** (600, 24/32, -0.015em): the open conversation's subject, and the empty state's title.
- **Body** (400, 15/25, 16px between paragraphs): message text in the reader and the composer.
- **UI** (400, 14/20; 500 for unread sender and subject, the active place, the sender name in the reader, Send): everything in the sidebar and fields.
- **Row**: the sender 14/18 (600 when unread, else 400), the subject 13/18, the time and thread count 12/16.
- **Meta and label** (400, 13/20 and 13/18): times, sizes, "to you, at Personal", the Accounts label.
- **Monograms** (600, .02em): 9/12 in a 20px icon, 11/14 in 28px, 13/16 in 36px.

## Layout

Three panes side by side, no cards, no raised surfaces, no shadows in the main window.

- **Top line**: 56px tall with 12px top padding, so everything on it is centred 34px from the top: the window buttons and sidebar toggle, the list title with search and new message, and the message actions.
- **Sidebar**: 208px, 14px side padding. Places 24px below the top line, 34px rows 2px apart. Accounts 28px below that: a 13px label, 30px rows, the first four then "N more".
- **List**: 404px with 10px side padding and a hairline on its right. Header 60px. Rows 52px with 2px between them: a 28px sender icon in its own column, 10px from the text, and beside it two lines centred in the row, the first 20px and the subject 18px with no gap.
- **Message**: the rest. Actions with 36px side padding (left: archive, delete, flag, mark unread, more; right: reply, reply all, forward); content with 44px side padding filling the width.
- **Sidebar folded**: the list starts at the window edge; the window buttons and the toggle move to the left of the list's title line.
- **Composer**: 760px wide, 104px from the top, centred, over the app faded to a third of its strength.

The real macOS window buttons sit over the reserved space at the left of the top line (52px wide); the desktop shell positions them so their centres are 34px from the top.

## Elevation & Depth

Flat. Depth exists only for what floats over the app.

### Shadow Vocabulary

- **Composer, palette, shortcuts**: `0 28px 70px rgba(0,0,0,.55)` dark, `0 28px 70px rgba(20,20,22,.16)` light, radius 14.
- **From list, menus, tooltips, toasts**: `0 16px 40px rgba(0,0,0,.5)` dark, `0 16px 40px rgba(20,20,22,.14)` light, radius 10.
- **Scrim**: the ground colour at 68% over the panes, which reads as the panes at 32% opacity.

## Shapes

Rows and attachment chips 8px; icon buttons, options and Send 7px; floating lists 10px; the composer 14px; recipient and search chips fully round; sender icons round.

## Components

### Sender icons

Round, 20px in the list and recipient chips, 28px for an earlier message, 36px for the open one. A real picture when the sender-icon service has one, from `GET /sender-icon?address=<email>`, which answers with an image, `204` when there is none, or `503` when a source did not answer, in which case the monogram shows and the app asks again after two minutes, up to three times: a contact photo, a Gravatar, the brand's BIMI logo, or the sharpest icon its website declares (linked icons, then its web app manifest, then the usual fixed addresses and the home page's own square image, from `itemprop="image"` on a `meta`, `link` or `img`). A picture that declares more than 2048 pixels a side, or more than 2048 × 2048 in all, is refused by the service and by the app before it is decoded, as is anything over 512 KB, an animated picture, and an SVG that brings in a picture of its own. The picture is fetched once per sender and drawn for each size into a single circle at the display's real scale, cut round once so nothing behind it shows at the edge: a photo fills the circle; round artwork is drawn just past the edge so its own soft rim never shows; a logo on a solid square or rounded tile sits on a plate of that colour, kept whole; a shape on a clear background sits in the middle of a white plate, or a near-black one when the shape is light. A bitmap is never enlarged more than 1.25 times; one too small to look sharp at 36px keeps the monogram at every size. Otherwise a monogram on one of ten muted tints chosen stably from the address; the owner's own messages use `#2A2D30`/`#C9C7C1`. The space is always reserved and a picture replaces the monogram only once decoded, so nothing shifts or flickers.

### List rows

Two lines beside the 28px icon, so the sender and subject share one left edge: the sender (or first names) with a quiet thread count, then draft, attachment or invite, flag and the time at the right; under it the subject. Unread and read differ across the whole row, with no dot: unread is the sender in primary text at 600 with the subject and time in `#A9ABAD`; read is the sender in `#9DA0A3` at 400 with the subject and time in `#7F8286`. The snippet is not shown in the list; it appears on the reader's earlier messages. The row's subject is cleaned for the list only: no reply prefixes (a lone forward keeps its one), no leading emoji, no leading tag or label that repeats the sender or is a generic `[Notice]` or `[EXT]`, no trailing attribution to the sender, and no trailing date that is the day it arrived. The reader, search and replies keep the original. The open conversation is filled; that is the whole selected state. Picked rows (X, Shift with J/K or the arrows, Command-click) trade the icon for a filled check. Hover is a faint fill and nothing more; there are no hover actions.

### Reader

Subject, then earlier messages one line each (28px icon, name or "You", first words, day), a hairline under the last, then the open message: 36px icon, name at 500, "to you, at Personal" beneath, date and time at the right; the body; attachments 26px below as quiet chips where saving appears on hover in place of the size. Nothing at the bottom.

### Composer

To, From and Subject rows, 48px each with a 56px label. Recipients are chips; Cc and Bcc are quiet words at the right that reveal their rows. From shows the account name and address with a chevron and opens a list of every sending identity, the current one checked, filtered by typing. The editor is Tiptap: bold, italic, underline, link, bulleted list and quote, with pasted text taking the surrounding style. In a reply the quoted message is folded behind a small rounded "…" with "Lena's message is included below", and is sent with the reply. The toolbar ends with discard and the soft grey Send.

### Helpers in the reader and list

Each of these is drawn only when it has something to say, in the existing vocabulary.

- **Quick chips**: a code to copy or the one button a message is about, above the body in the attachment chip's shape (soft fill, 36px, radius 8, icon, value in text, a 13px meta word). Nothing on mail without them.
- **Invite card**: a calendar invite above the body, 22px clear of it, at most 672px wide, in the attachment chip's soft fill (radius 8, 12px padding, 14px on the left). A 16px calendar icon, then the title at 500 or, for a reply, who answered and how; the day and time in the owner's zone with the length; then the repeat, the place or meeting link, and who was invited in secondary text, each line only when there is something to say. One button at the right, "Add to Calendar", or "Open in Calendar" for a reply or a cancellation, opens the invite in Calendar under a name taken from its title. A cancellation says who cancelled in the read-text colour. The card stands in for its calendar file, so that file is not shown among the attachments; a row whose newest message is an invite shows a calendar where the paperclip would be.
- **Parcel numbers** are ordinary links in the body.
- **Link status**: the hovered link's address at the reader's bottom left, 13px secondary text on the popover surface, gone when the pointer leaves.
- **Seen line**: a 32px line in the list under what arrived since the user last looked, "Already seen" in 13px secondary with a strong hairline after it.
- **Draft marker**: a 13px square-pen in secondary before the attachment marker on a row with an unsent reply.
- **Exact times**: every short or relative time shows the full date and time in the tooltip on hover.
- **Enlarged image**: an image clicked in a message, on the scrim, radius 8 on paper.
- **Recipients in Sent and Drafts**: rows name who the mail went to, with the first recipient's icon.

### Helpers in the composer

- **Recipient suggestions** are ranked by who the user writes to, in the From list's style.
- **People usually included** sit after the recipient chips as quiet secondary words with a plus, chip-shaped on hover.
- **The From warning**: "Usually from …" in 13px secondary at the From row's right, with a "Use it" text button.
- **Concerns before sending**: a strip above the toolbar, divider above it, one 13px sentence each in the read-text colour; Send reads "Send anyway". Holding Option makes it "Send and archive" on a reply.
- **The signature** for the From account sits under the editor at reduced strength and is added when the message goes.
- **Attach** opens a small menu on the desktop: choose files, latest screenshot, latest download.

### Navigation

Places are text with no icon: Inbox, Flagged, Drafts, Sent, Junk, each across every account. Choosing an account narrows the current place to it; choosing it again widens back. Every other mailbox is reached from the command palette and for moving.

### Search

The search icon or / turns the list title into the query. Results narrow while typing; Enter opens the first. Chips above the results narrow further by sender, account, attachment or unread, applied by click or by the 1 to 9 keys, with no key printed.

### Engine notices

Quiet blocks at the top of the list, set apart by a hairline: Mail not running (with a button to start it hidden), Automation denied, read-only, reconnecting. A healthy state says nothing.

## Do's and Don'ts

### Do:

- **Do** keep a message open at all times; open the next one after archiving or deleting.
- **Do** use the theme tokens by name for every colour, size and type step.
- **Do** keep icons for actions only, Lucide at 16px with a 2.2 stroke.
- **Do** keep every shortcut working while drawing none of them.

### Don't:

- **Don't** print a key anywhere outside the shortcuts reference.
- **Don't** add hover actions to rows, a bar down the side of the selected row, or a border around it.
- **Don't** use amber for anything but unread and flagged.
- **Don't** add status that has no job: no "Up to date", no counts that restate the obvious, no decorative dots.
- **Don't** build a chat-style conversation view; it waits on mockups.
- **Don't** put cards, shadows or raised surfaces in the main window.
