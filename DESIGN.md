---
name: Mailbridge
description: A quiet three-pane mail client on one dark ground, keyboard first, with nothing on screen that has no job.
colors:
  ground: "#0A0A0A"
  soft-fill: "#171717"
  faint-fill: "#121212"
  hairline: "#121212"
  hairline-strong: "#222222"
  text-primary: "#EEEEEE"
  text-read: "#B6B6B6"
  text-body: "#D4D4D4"
  icon: "#A3A3A3"
  text-secondary: "#8F8F8F"
  text-muted: "#858585"
  row-sender-read: "#9E9E9E"
  row-quiet: "#878787"
  flag: "#F2A93B"
  composer: "#111111"
  composer-border: "#222222"
  composer-divider: "#1A1A1A"
  chip: "#1C1C1C"
  send: "#262626"
  popover: "#141414"
  popover-border: "#262626"
  popover-chosen: "#1C1C1C"
  danger: "#E8806F"
  light-ground: "#FCFCFC"
  light-soft-fill: "#EFEFEF"
  light-faint-fill: "#F5F5F5"
  light-hairline: "#EBEBEB"
  light-text-primary: "#171717"
  light-text-secondary: "#5F5F5F"
  light-flag: "#B87406"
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

True neutral greys with no tint, taken from the owner's own dark theme for T3 Code: a near-black ground, one step up for hover, one more for what is open, and grey text. Colour appears only where it means something: a flag, a sender's icon, and the words of a send problem.

### Neutral

- **Ground** (`#0A0A0A`): the window and all three panes.
- **Reader texture** (dark only): the message pane, toolbar included, carries the owner's Pixel Mono star-field from their T3 Code theme (`apps/web/src/assets/reader-texture.webp`, tiled at 1920 by 1200) under a ground veil of 36% and T3's darker band down the middle. The veil keeps the brightest star at `#5B5B5B`, so body text keeps 4.5:1 on any pixel and every text step keeps it on the haze. Sidebar and list stay flat. Text-only mail and re-set designed mail are transparent over it; the texture belongs to the pane and never moves with a message. Light has no texture.
- **Faint fill** (`#121212`): hover on a row, and the keyboard's row while picking several.
- **Soft fill** (`#171717`): the open conversation, picked rows, the active place, an attachment chip, a search chip, a hovered icon button.
- **Hairline** (`#121212`, the hover step) between panes and under the earlier-message line; **strong hairline** (`#222222`) for quotes, inputs and the seen line.
- **Text ladder**: primary `#EEEEEE`, message body `#D4D4D4`, read sender and subject `#B6B6B6`, icons and secondary labels `#A3A3A3` (the theme's accent grey), snippets, times and addresses `#8F8F8F`, muted section label and quiet counts `#858585`. A read row's sender is `#9E9E9E`, and its subject and time, and every row's thread count, are `#878787`. The primary, read and muted steps were sampled from T3 Code's sidebar; every step clears 4.5:1 on each fill it can sit on, the chosen row of a floating list included.
- **Surfaces over the app**: the composer, command palette and shortcuts window are `#111111` with a `#222222` border; field dividers `#1A1A1A`; chips and the active format `#1C1C1C`; the Send button `#262626`; the From list, menus, tooltips and toasts `#141414` with a `#262626` border; the chosen row in any of them `#1C1C1C`.
- **Unread** is weight and brightness, never colour: an unread row's sender is primary text at 600, and the Inbox count is primary text where a quiet total is muted.

### Meaning

- **Flag** (`#F2A93B` dark, `#B87406` light): the flag on a row and the flag button of a flagged message. Nothing else. The light value keeps 3:1 on the soft fill.
- **Danger** (`#E8806F` dark, `#B2382A` light): only for an address that is not valid and for words saying why a message cannot go.
- **Sender icons**: ten muted monogram tints chosen stably from the address; the owner's own are neutral `#262626`/`#B6B6B6`.

### Named Rules

**The Meaning Rule.** Everything is grey unless the colour says something: amber is a flag, red is a send problem, a tint is a sender. Unread, open, picked and active are shown with weight and grey steps.

**The Light Theme Rule.** Light is derived the same way, true neutral with the same steps reversed: ground `#FCFCFC`, faint fill `#F5F5F5`, soft fill `#EFEFEF`, hairline `#EBEBEB`, primary text `#171717`, secondary `#5F5F5F`. Every text step keeps 4.5:1. The theme follows the system setting and is applied by CSS before first paint.

## Typography

**Family:** Hanken Grotesk, variable, bundled from `@fontsource-variable/hanken-grotesk`. While the owner chooses a family, the command palette offers "Font: Hanken Grotesk", "Font: SF Pro", "Font: Inter", "Font: Geist", "Font: IBM Plex Sans" and "Font: Source Sans 3"; the choice applies at once, is remembered across launches, and only the chosen family is loaded, as data bundled with the app (`apps/web/src/state/interfaceFont.ts`). The type scale is the same in every family. Message bodies written by hand are set in the same family, inside the message frame. A designed message is re-set in the theme: its page becomes the ground, its panels the soft fills, its grey text the text steps and its stock fonts this family, while brand colours, buttons, pictures and chosen fonts stay the sender's. "Show original colours" shows it as sent, on paper.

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

Round, 20px in the list and recipient chips, 28px for an earlier message, 36px for the open one. A real picture when the sender-icon service has one, from `GET /sender-icon?address=<email>`, which answers with an image, `204` when there is none, or `503` when a source did not answer, in which case the monogram shows and the app asks again after two minutes, up to three times. A site that refuses the lookup (401, 403 or 451) also leaves the monogram, without retries, and is asked again the next day; when a lookup ends with nothing, a picture the previous rules kept for that sender is used if it still passes today's checks. The service asks for pages and pictures with a browser's request headers. The picture comes from: a contact photo, a Gravatar, the brand's BIMI logo, or the sharpest icon its website declares (linked icons, then its web app manifest, then the usual fixed addresses and the home page's own square image, from `itemprop="image"` on a `meta`, `link` or `img`). A picture that declares more than 2048 pixels a side, or more than 2048 × 2048 in all, is refused by the service and by the app before it is decoded, as is anything over 512 KB, an animated picture, and an SVG that brings in a picture of its own. The picture is fetched once per sender and drawn for each size into a single circle at the display's real scale, cut round once so nothing behind it shows at the edge: a photo fills the circle; round artwork is drawn just past the edge so its own soft rim never shows; a logo on a solid square or rounded tile sits on a plate of that colour, kept whole; a shape on a clear background sits in the middle of a white plate, or a near-black one when the shape is light. A bitmap is never enlarged more than 1.25 times; one too small to look sharp at 36px keeps the monogram at every size. Otherwise a monogram on one of ten muted tints chosen stably from the address; the owner's own messages use `#262626`/`#B6B6B6`. The space is always reserved and a picture replaces the monogram only once decoded, so nothing shifts or flickers.

### List rows

Two lines beside the 28px icon, so the sender and subject share one left edge: the sender (or first names) with a quiet thread count, then draft, attachment or invite, flag and the time at the right; under it the subject. Unread and read differ across the whole row, with no dot: unread is the sender in primary text at 600 with the subject and time in `#A3A3A3`; read is the sender in `#9E9E9E` at 400 with the subject and time in `#878787`. The snippet is not shown in the list; it appears on the reader's earlier messages. The row's subject is cleaned for the list only: no reply prefixes (a lone forward keeps its one), no leading emoji, no leading tag or label that repeats the sender or is a generic `[Notice]` or `[EXT]`, no trailing attribution to the sender, and no trailing date that is the day it arrived. The reader, search and replies keep the original. The open conversation is filled; that is the whole selected state. Picked rows (X, Shift with J/K or the arrows, Command-click) are filled too and trade the icon for a filled check. Hover is a faint fill and nothing more; there are no hover actions.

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

### Apple Mail in the background

Mailbridge keeps Apple Mail running with no Dock icon and no window, so mail keeps arriving and Mail is never in the way. Mailbridge never quits Mail.

- **Mail not running when Mailbridge needs it:** start it quietly: no Dock icon, not in the app switcher, never activated, no window. Then read back what happened. If the quiet start was refused, failed, timed out, answered nonsense or left a window on screen, finish the start the old way, hidden with its Dock icon, and log what was found.
- **Mail already running, in whatever form, is left exactly as it is.** A person who opened Mail and wants its Dock icon gone quits Mail themselves.
- **Mail quit while Mailbridge runs** stays quit: nothing watches Mail. The list shows the "Mail not running" notice, and its button brings Mail back, without its Dock icon. Mail is started only at Mailbridge's start when it is not running, by that button, and when an action or a send needs it.
- **Show Apple Mail**, in the command palette, opens Mail as a normal app in front, with its Dock icon and window. It waits its turn behind any action or send in progress, and reports an error if Mail did not come up as a normal app. No key printed, no permanent control.
- **When Mailbridge quits**, Mail is left running as it is, so mail keeps arriving. Opening a quiet Mail turns it back into a normal app with its Dock icon and window, so nobody is left with a Mail they cannot reach.
- **Sending from a quiet Mail** minimises Mail's viewer windows before the send, as for a hidden Mail, so the send leaves nothing on screen.
- **This relies on an undocumented macOS option**, `_kLSOpenOptionUIElementLaunchKey`, checked before every use. When macOS does not offer it, Mail starts the old way, hidden with its Dock icon, and the reason is logged. That is all a person sees.
- No setting. The fallback is the old behaviour, so there is nothing to turn off.

## Do's and Don'ts

### Do:

- **Do** keep a message open at all times; open the next one after archiving or deleting.
- **Do** use the theme tokens by name for every colour, size and type step.
- **Do** keep icons for actions only, Lucide at 16px with a 2.2 stroke.
- **Do** keep every shortcut working while drawing none of them.

### Don't:

- **Don't** print a key anywhere outside the shortcuts reference.
- **Don't** add hover actions to rows, a bar down the side of the selected row, or a border around it.
- **Don't** use colour for state: amber is only a flag, and unread, open and picked are grey steps and weight.
- **Don't** add status that has no job: no "Up to date", no counts that restate the obvious, no decorative dots.
- **Don't** build a chat-style conversation view; it waits on mockups.
- **Don't** put cards, shadows or raised surfaces in the main window, or texture anywhere but the message pane.
