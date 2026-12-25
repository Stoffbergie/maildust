---
name: Maildust
description: A quiet three-pane mail client on one dark ground, keyboard first, with nothing on screen that has no job.
colors:
  ground: "#0A0A0A"
  soft-fill: "#171717"
  open-fill: "#151515"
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
  light-open-fill: "#F1F1F1"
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
  plate: 12px
  file-row: 10px
  clip: 6px
  type-label: 5px
  page: 4px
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
  page: 420px
  page-clip: 300px
  file-row: 48px
  picture-tile: 176px
  single-picture: 480px
  pair-picture: 320px
  strip: 84px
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
  attachment-plate:
    backgroundColor: "{colors.soft-fill}"
    rounded: "{rounded.plate}"
    padding: 16px
  attachment-row:
    backgroundColor: "{colors.soft-fill}"
    textColor: "{colors.text-body}"
    rounded: "{rounded.file-row}"
    height: 48px
    padding: 0 8px 0 14px
  from-option-chosen:
    backgroundColor: "{colors.popover-chosen}"
    rounded: "{rounded.button}"
    height: 38px
    padding: 0 10px 0 12px
---

# Design System: Maildust

## Overview

The owner designed this interface round by round. It is a mail client for one person who lives on the keyboard and reads mail from several accounts all day. The feeling is minimal but not underbaked: three panes on one dark ground, separated only by hairlines, with type doing the work that boxes and colour do elsewhere.

Sidebar, list and message are always on screen. A message is always open; the only time the message pane is empty is when the place is truly empty. When only unsent drafts or scheduled sends are listed, the pane stays blank. The sidebar folds away with its toggle or M, and the choice is remembered.

Every action has a key, and no key is printed anywhere: not on buttons, not in tooltips, not in the command palette. The shortcuts reference opens only when asked for from the command palette.

Colours and type steps are theme tokens, and components use them by name (`bg-soft`, `text-secondary`, `text-title`, `h-row`, `w-list`). Do not scatter literal values through components. Every colour is painted from a theme (`packages/shared/src/themePalette.ts`, see "Themes" under Colors); type steps and sizes live in `apps/web/src/index.css`.

## Colors

True neutral greys with no tint, taken from the owner's own dark theme for T3 Code: a near-black ground, one step up for hover, one more for what is open, and grey text. Colour appears only where it means something: a flag, a sender's icon, and the words of a send problem.

### Neutral

- **Ground** (`#0A0A0A` under T3 Code's own grain): the window and all three panes. The grain is the same fractal-noise tile T3 lays over its body and sidebar (`--grain`, 256px, 3.5%), so the ground is drawn as `#0D0D0D` on average with ±1 noise between `#0A0A0A` and `#111111`, exactly as T3 draws its sidebar; rows, fills, hairlines and text sit flat on top of it. The desktop window paints `#0D0D0D` before the page arrives (light `#FBFBFB`).
- **Reader texture** (dark only): the message pane, toolbar included, carries the owner's Pixel Mono star-field from their T3 Code theme (`apps/web/src/assets/reader-texture.webp`, tiled at 1920 by 1200, its alpha at 60% of the original) over the grained ground, with T3's darker band down the middle on top. At 60% the brightest star stays below `#595959`, so body text keeps 4.5:1 on any pixel and every text step keeps it on the haze. Sidebar and list carry only the grain. Text-only mail and re-set designed mail are transparent over it; the texture belongs to the pane and never moves with a message. Light has the grain and no stars.
- **Faint fill** (`#121212`): hover on a row, and the keyboard's row while picking several.
- **Open fill** (`#151515`, T3's active row): the open conversation.
- **Soft fill** (`#171717`, T3's selected row): picked rows, the active place, an attachment chip, a search chip, a hovered icon button.
- **Hairline** (`#121212`, the hover step) between panes and under the earlier-message line; **strong hairline** (`#222222`) for quotes, inputs and the seen line.
- **Text ladder**: primary `#EEEEEE`, message body `#D4D4D4`, read sender and subject `#B6B6B6`, icons and secondary labels `#A3A3A3` (the theme's accent grey), snippets, times and addresses `#8F8F8F`, muted section label and quiet counts `#858585`. A read row's sender is `#9E9E9E`, and its subject and time, and every row's thread count, are `#878787`. The primary, read and muted steps were sampled from T3 Code's sidebar; every step clears 4.5:1 on each fill it can sit on, the chosen row of a floating list included.
- **Surfaces over the app**: the composer, command palette and shortcuts window are `#111111` with a `#222222` border; field dividers `#1A1A1A`; chips and the active format `#1C1C1C`; the Send button `#262626`; the From list, menus, tooltips and toasts `#141414` with a `#262626` border; the chosen row in any of them `#1C1C1C`.
- **Unread** is weight and brightness, never colour: an unread row's sender is primary text at 600. Place counts are all quiet totals in muted text; an account's unread count too.

### Meaning

- **Flag** (`#F2A93B` dark, `#B87406` light): the flag on a row and the flag button of a flagged message. Nothing else. The light value keeps 3:1 on the soft fill.
- **Danger** (`#E8806F` dark, `#B2382A` light): only for an address that is not valid and for words saying why a message cannot go.
- **Sender icons**: ten muted monogram tints chosen stably from the address; the owner's own are neutral `#262626`/`#B6B6B6`.

### Named Rules

**The Meaning Rule.** Everything is grey unless the colour says something: amber is a flag, red is a send problem, a tint is a sender. Unread, open, picked and active are shown with weight and grey steps.

**The Light Theme Rule.** Light is derived the same way, true neutral with the same steps reversed and the same grain: ground `#FCFCFC` (drawn `#FBFBFB` on average), faint fill `#F5F5F5`, open fill `#F1F1F1`, soft fill `#EFEFEF`, hairline `#EBEBEB`, primary text `#171717`, secondary `#5F5F5F`. Every text step keeps 4.5:1. The theme follows the system setting and is applied by CSS before first paint.

### Themes

Every colour is a token painted from a theme. The values above are the default theme, Maildust, in dark and light; `index.css` carries the same values so the page has them before any script runs. Another theme is a file in T3 Code's format: a canvas and an accent, and optionally single colours by T3 Code's role names (`text`, `textMuted`, `border`, `input`, `surface`, `surfaceOverlay`, `error`, `warning`). The canvas is the ground, the accent the icon grey's place, `text` the primary text and `textMuted` the secondary step; roles Maildust has no use for are ignored. Every token a theme does not name is the default's own step taken onto its canvas, in the canvas's hue: a neutral canvas of `#0A0A0A` or `#FCFCFC` gives back the default exactly.

Every theme meets these rules. A colour that does not is moved just far enough to meet them: in lightness when that is enough, so it keeps its hue, and otherwise toward the primary text.

- A ground darker than the middle grey is painted in the dark tone (dark shadows, the dark sender tints, mail re-set dark), whatever the file calls its appearance.
- Primary text keeps 7:1 on the ground when it is generated and the canvas allows it (a mid-grey canvas allows less), and 4.5:1 always.
- A fill a theme names too close to the primary text is moved toward the ground until primary text keeps 4.5:1 on it; the Send fill keeps it on hover too, when the button is drawn 10% brighter.
- Every text step (body, read, sender read, icon, secondary, row quiet, muted) keeps 4.5:1 on each fill it can sit on: the ground, faint, open and soft fills, the composer, the popover and its chosen row, and the chip; primary and body text on the Send button too.
- Danger keeps 4.5:1 on the ground, the composer, the popover and the chip; the flag keeps 3:1 on the ground and the soft fill.

The owner picks a theme with "Change theme" in the command palette (⌘⌥A) and between following the system, Light and Dark with "Change appearance". A theme made for one appearance takes that half; one with both takes both. The default is always offered. The choice lives on Maildust's server, so every window changes together and anything that sets it from outside the app sets the same one; each window remembers the paint it last showed and draws it before its first frame, and the desktop window opens filled with the chosen theme's ground. The reader's star-field belongs to the default dark theme only.

A theme file is a `.json` file in T3 Code's format in the `themes` folder of Maildust's Application Support folder; its name without `.json` is its id. The app follows the folder as files are added, changed or removed, and a theme published from outside the app is written there. A file is used only when it has at least one colour, every colour can be read, its CSS loads no files (no `@import`, no `image-set()`, and `url()` only with `data:` or `#id`), and its id is not a built-in's; one that fails is left out and the reason is logged, and a publish that fails is refused with the reason. When the chosen theme's file goes away, the window shows the default until it comes back.

A theme's `css` applies after the app's own styles, cleaned the way T3 Code cleans it: the browser parses it first and anything that could load a file is dropped. It never reaches mail drawn in a message frame, which is a separate document; text-only mail is drawn by the app and takes the app's styling, as the subject does. The root carries `.dark` in the dark tone, as in T3 Code. Theme CSS may rely on these selectors, which stay stable: `[data-sidebar]` the sidebar, `[data-place]` a place, `[data-account]` an account, `[data-list-pane]` the list, `[data-conversation-row]` a row in it, `[data-reader]` the reader, `[data-composer]` the composer, and `[data-palette-dialog]` the command palette. T3 Code's own names for the same places work too, so a T3 Code theme's CSS carries over: `[data-slot="sidebar"]`, `[data-workspace-area="conversation"]` for the reader, and `[data-slot="dialog-popup"]` for dialogs, the palette and the enlarged image. Other class names are Tailwind utilities and change. While "Change theme" or a first-run or problem screen is open the CSS is set aside, so a theme that hides things can always be changed and never hides what to do.

A JPEG, PNG or WebP image of up to 16 MB beside a theme file, named `<id>.jpg`, `.png` or `.webp`, is that theme's background: theme CSS shows it with `var(--theme-background-image)`, as in T3 Code. Replacing or removing the image shows at once. Readability over an image is the theme's to keep; only the default dark theme's star-field is tuned to keep text at 4.5:1.

## Typography

**Family:** Hanken Grotesk, variable, bundled from `@fontsource-variable/hanken-grotesk`. While the owner chooses a family, the command palette offers "Font: Hanken Grotesk", "Font: SF Pro", "Font: Inter", "Font: Geist", "Font: IBM Plex Sans" and "Font: Source Sans 3"; the choice applies at once, is remembered across launches, and only the chosen family is loaded, as data bundled with the app (`apps/web/src/state/interfaceFont.ts`). The type scale is the same in every family. Mail a person wrote and notices that are mostly text are set in the chosen family too, inside the message frame, which is handed the family's faces as bytes; a designed message keeps its sender's type. See "Message bodies" under Components.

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
- **Sidebar**: 208px, 14px side padding. Places 24px below the top line, 34px rows 2px apart. Accounts 28px below that: a 13px label, 30px rows, the first four then "N more". "N more" and "Fewer" are one quiet toggle, not a row: the 13px label size in muted text with a 14px chevron after it, pointing down to show more and up to show fewer, and no fill; hover brightens it to primary text.
- **List**: 404px with 10px side padding and a hairline on its right. Header 60px. Rows 52px with 2px between them: a 28px sender icon in its own column, 10px from the text, and beside it two lines centred in the row, the first 20px and the subject 18px with no gap.
- **Message**: the rest. Actions with 36px side padding (left: settle, flag, Unsubscribe when the email offers it, more; right: reply, reply all, forward); content with 44px side padding filling the width.
- **Sidebar folded**: the list starts at the window edge; the window buttons and the toggle move to the left of the list's title line.
- **Composer**: 760px wide, 104px from the top, centred, over the app faded to a third of its strength.

The real macOS window buttons sit over the reserved space at the left of the top line (52px wide); the desktop shell positions them so their centres are 34px from the top.

## Elevation & Depth

Flat. Depth exists only for what floats over the app.

### Shadow Vocabulary

- **Composer, palette, shortcuts**: `0 4px 14px rgb(0 0 0 / 35%), 0 28px 70px rgb(0 0 0 / 55%)` dark, `0 4px 12px rgb(23 23 23 / 6%), 0 28px 70px rgb(23 23 23 / 16%)` light, radius 14.
- **From list, menus, tooltips, toasts**: `0 2px 8px rgb(0 0 0 / 35%), 0 16px 40px rgb(0 0 0 / 50%)` dark, `0 2px 6px rgb(23 23 23 / 6%), 0 16px 40px rgb(23 23 23 / 14%)` light, radius 10.
- **Scrim**: the ground colour at 68% over the panes, which reads as the panes at 32% opacity.

## Shapes

Rows and attachment chips 8px; icon buttons and Send 7px; floating lists 10px with concentric 6px options inside 4px padding (and 8px rows inside the palette's 6px padding); the composer 14px; recipient and search chips fully round; sender icons round.

## Motion & Interaction

- **Keyboard-first means zero delay on high-frequency actions**: triage navigation, sidebar folding, the command palette (⌘K, V, ⌘⌥A), and keyboard-opened Snooze (H) never animate.
- **Occasional surfaces use strong ease-out** (`cubic-bezier(0.23, 1, 0.32, 1)`): centred dialogs and the image viewer enter in 180ms and exit in 120ms together with their scrim; pointer-opened menus, popovers and tooltips scale from `var(--transform-origin)` in 150ms and exit in 100ms; closing overlays drop pointer events immediately (`data-ending-style:pointer-events-none`) and keep their content mounted until the exit completes.
- **Warm tooltip groups switch instantly**: once a tooltip is open, adjacent triggers switch without fading (`data-instant:transition-none`).
- **Tactile press stays subtle and never touches flat rows**: buttons (`0.97`), chips (`0.97`) and icon buttons (`0.95`) scale slightly on `:active`; list rows, sidebar rows and menu items stay flat.
- **Reduced motion removes movement, not feedback**: under `prefers-reduced-motion: reduce`, scale and translate tokens collapse to `1` and `0` while short opacity fades remain.
- **Focus stays visible for keyboard navigation**: interactive controls never strip `:focus-visible` without a matching visible state, and dynamic state labels hold their widest width so sibling controls never shift.

## Components

### Sender icons

Round, 20px in the list and recipient chips, 28px for an earlier message, 36px for the open one. A real picture when the sender-icon service has one, from `GET /sender-icon?address=<email>`, which answers with an image, `204` when there is none, or `503` when a source did not answer, in which case the monogram shows and the app asks again after two minutes, up to three times. A site that refuses the lookup (401, 403 or 451) also leaves the monogram, without retries, and is asked again the next day; when a lookup ends with nothing, a picture the previous rules kept for that sender is used if it still passes today's checks. The service asks for pages and pictures with a browser's request headers. The picture comes from: a contact photo, a Gravatar, the brand's BIMI logo, or the sharpest icon its website declares (linked icons, then its web app manifest, then the usual fixed addresses and the home page's own square image, from `itemprop="image"` on a `meta`, `link` or `img`). A picture that declares more than 2048 pixels a side, or more than 2048 × 2048 in all, is refused by the service and by the app before it is decoded, as is anything over 512 KB, an animated picture, and an SVG that brings in a picture of its own. The picture is fetched once per sender and drawn for each size into a single circle at the display's real scale, cut round once so nothing behind it shows at the edge: a photo fills the circle; round artwork is drawn just past the edge so its own soft rim never shows; a logo on a solid square or rounded tile sits on a plate of that colour, kept whole; a shape on a clear background sits in the middle of a white plate, or a near-black one when the shape is light. A bitmap is never enlarged more than 1.25 times; one too small to look sharp at 36px keeps the monogram at every size. Otherwise a monogram on one of ten muted tints chosen stably from the address; the owner's own messages use `#262626`/`#B6B6B6`. The space is always reserved and a picture replaces the monogram only once decoded, so nothing shifts or flickers.

### List rows

Two lines beside the 28px icon, so the sender and subject share one left edge: the sender (or first names) with a quiet thread count, then draft, attachment or invite, flag and the time at the right; under it the subject. Unread and read differ across the whole row, with no dot: unread is the sender in primary text at 600 with the subject and time in `#A3A3A3`; read is the sender in `#9E9E9E` at 400 with the subject and time in `#878787`. The snippet is not shown in the list; it appears on the reader's earlier messages. The row's subject is cleaned for the list only: no reply prefixes (a lone forward keeps its one), no leading emoji, no leading tag or label that repeats the sender or is a generic `[Notice]` or `[EXT]`, no trailing attribution to the sender, and no trailing date that is the day it arrived. The reader, search and replies keep the original. The open conversation is filled; that is the whole selected state. Picked rows (X, Shift with J/K or the arrows, Command-click) are filled too and trade the icon for a filled check. Hover is a faint fill and nothing more; there are no hover actions.

Right-clicking a row (or Control-clicking it) opens a menu at the pointer, in the menus' style: Settle, Move to mailbox…, Unsubscribe when the row's newest email offers it, Flag or Unflag, Mark read or Mark unread, then a hairline and Delete. No keys are printed. It acts on all the picked rows when the row is one of them, else on that row alone, which keeps the faint fill while the menu is open. It opens nothing, leaves the picked rows and the open conversation as they are, and each answer does what its key does, with the same Undo and the same questions. Unsubscribe waits for nothing: when the email is still loading as the menu opens, its line is held dimmed and lights up if the email offers it, so nothing under the pointer moves. Escape or a click elsewhere closes it.

### Reader

Subject, then earlier messages one line each (28px icon, name or "You", first words, day), a hairline under the last, then the open message: 36px icon, name at 500, "to you, at Personal" beneath, date and time at the right; the body; its attachments 26px below, shown as what they are (see Attachments). Nothing at the bottom.

### Message bodies

How a message's HTML is shown is decided from the message itself, the same way every time (`packages/shared/src/messageLook.ts`), from what the sender wrote and not from a message they quoted:

- **Written**: mail a person wrote. It carries a mail program's marks (Gmail, Outlook, Apple Mail and others) and no more than one sign of a design, or it has no sign of a design and at most one table. It is set in the app's theme: Hanken at 15/25, the text steps, the ground; every font but a fixed-width one becomes Hanken.
- **Notice**: a notification that is mostly text in a simple layout, with one sign of a design at most, and that one only a fixed-width column or a few small pictures. It is set in the app's theme too.
- **Designed**: everything else, which is anything with a brand or dark background, a background picture, a large picture, a downloaded font or a filled button, or two signs together. It is set in the app's theme as well, keeping its own type: the owner asked for every message to match the theme by default.

In the theme, the sender's paper becomes the ground, panels the soft fills, grey text the text steps and rules the hairlines; coloured text keeps its hue, standing as far off the ground as it stood off the sender's paper, up to the body text step and never under 4.5:1, and a dark logo on a clear background is flipped so it does not vanish; light and dark here follow the same rule as a theme's tone, whichever of black or white reads better on the colour, so a mid-tone canvas such as orange keeps a black logo black. Mail is set again in place whenever the palette changes, between two dark themes or on a live edit of the theme file too, so a message never keeps another theme's colours; one with a real part in the tone that would vanish, such as dark lettering beside a coloured mark, or whose tone is not known in time, keeps the colour it sat on as sent behind it; a colourful illustration is left as it is. The paper is the sender's page colour wherever it is set, the page itself included, and the frame takes the app's colour scheme whatever the message asks for, so the browser never paints a light backdrop behind it. A surface is decided once and the whole of it follows: a message is never half re-set. A solid brand band stays as the sender made it, with its logo and words in the sender's colours, and a card or panel that begins on it takes the same fill as the rest of that card on the page, so no part of it stays the sender's white on the app's dark ground. Every piece of text has its colour written, so none changes because a colour above it did. Text the sender set on a colour of its own keeps its colour, moved in its hue, lighter or darker, only as far as reading needs; text on a picture keeps the sender's colour. A background picture is the sender's own and stays, unless it covers the page or is a small tile repeated as a texture: then it is paper and gives way to the ground with it. A solid brand band stays as the sender's colour with its logo. A white or grey strip behind a logo is paper like any other, so a card's logo row takes the card's fill, and the logo on it is decided for its new ground. As sent, the message sits on its own paper, its page colour or white, full width with the reader's 8px radius and a hairline edge, 22px under the sender line and 26px over the attachments, in its own type and spacing. A design with its own dark variant is shown in it when the app is dark, on the soft fill where it paints no page of its own; anything else stays light, so the sender's dark text never lands on the app's dark ground.

"Show as sent" in the More menu shows the open conversation as its sender made it, and "Match my theme" puts it back. The signature preview is always written mail; the quoted message in a reply follows the same rule as the reader.

### Ready when shown

A conversation appears at once and in its final layout. What is final when it appears: the text, every box at its size and place, the colours of its treatment and its fonts. What may arrive after: the pixels of a picture, into the space already kept for it, so nothing moves. A message is never held back for a picture's bytes.

The reader prepares a conversation out of sight and shows it once every open message in it has its body, its style sheets and fonts kept or given their short wait, and a box for every picture. A picture's box comes from the sender's width and height, or from its size learned earlier, or from its first bytes within 120 ms; one that has none by then gets a box of its own, the sender's width or the full width at 2:1 and no taller than 240px, with the picture fitted inside when it arrives. A remembered size is a hint: a picture that turns out to have another shape keeps the space and is drawn whole inside it. The style sheets a message links to are written into its frame, and the fonts its text uses are handed to the frame as bytes, ready from the first paint; a font that is not kept is left out, so text never waits for a font or changes font once shown. A picture that fails keeps its space, empty, with no broken-picture mark. A logo is turned light or dark for its new ground before the message is shown, from a look taken while the message was warmed or while it waited to be shown for other reasons; the message never waits for that look, a logo not yet known keeps the colour it sat on as sent for that showing, and nothing about it changes once the message is shown. A prepared conversation whose frames start again, after a theme change or new HTML, is not settled until they finish.

Ahead of time, the conversations around the keyboard's row and every row the list has drawn on screen are warmed in idle moments, three at a time: the newest message's body, its pictures' sizes, and its style sheets and the fonts its text uses, fetched through the local server with no cookies or referrer and from public addresses only. A row is warmed first the moment the pointer goes down on it; a row that scrolled away is no longer waited on, and leaving a place or a search drops what was waiting for it. Only rows in or near view are warmed, never the whole mailbox, because asking for a picture tells its sender. Warm data is kept, not drawn views: message bodies up to about 3 million characters, style sheets up to 1 million characters, fonts up to 6 MB and picture sizes up to 4,000 (remembered across restarts), each let go oldest first. A message nothing holds is let go after 20 seconds. Only the open conversation's next and previous are prepared in full, together, once it has settled; opening either shows it within a frame or two, and opening any warmed one shows it in well under 50 ms. A message never warmed waits up to 0.9 seconds for its style sheets and fonts.

The conversation on screen stays until the next is ready, for at most 2.5 seconds from the request as a backstop; after that the new one is shown as far as it has got, its header at least, with the usual words for a message not downloaded or no longer there. While the handoff lasts, the outgoing conversation and the toolbar take no clicks, and after 150 ms the outgoing conversation dims to 55%, with no spinner and no motion. The keyboard and the commands already act on the chosen conversation: settle, delete, flag and the read marks on its row's messages, and reply, reply all, forward, the code and link keys, unsubscribe, the sender sweep and copy-link on the message it shows open as its newest, waiting for it to arrive. Nothing in the outgoing conversation acknowledges the chosen one, and preparing or warming a conversation never marks it read.

### Attachments

A message's files sit below its body, shown as what they are, never as chips to click through to another app.

- **Count line**: with two or more files, "4 attachments · 4.5 MB" in 13px secondary, and Save all at the right in the icon colour with a 15px download icon. One file needs no count line.
- **Pages and text first**, each on a plate: the soft fill, radius 12, 16px padding. A PDF, or a document that carries a picture of its first page (Pages, Numbers, Keynote always; Office and OpenDocument when saved with one), shows the top of that page on paper, 420px wide at most, radius 4, clipped to 300px inside a radius-6 window. A text file (plain text, Markdown, logs, source, JSON, CSV) shows its first twelve lines on the ground inside the plate, 12.5/20; source and logs in the system's fixed-width face, prose in Hanken, CSV as columns with its first row at 500. Under it the name (13/18, 500, body text), the description in 12/16 muted ("PDF · 184 KB", "Word document · 12 KB"); a PDF's page count is shown only in the preview, where the viewer has the document open, and two 16px icon actions at the right: save, open in another app.
- **Pictures next, as pictures.** One is shown large: full width, no wider than the picture itself and no taller than 480px. Two share a row at one height, each as wide as its shape asks, together no taller than 320px. More than two wrap into a grid of 4:3 tiles at least 176px wide, cropped to fill, 12px apart across and 16px down. Each has its name and size under it, 8px below, and radius 8.
- **Anything else is a quiet row**: the soft fill, 48px, radius 10, a type label ("DWG", "ZIP": 11/14, 600, .04em, on the chip fill, radius 5), the name, the size in 12/16 muted and Save.
- Pictures the message's own HTML already shows inline stay where they are and are not repeated. A file whose name carries a path or hidden direction marks shows only its last part, cleaned.
- **Final when shown.** The server sends each picture's size (after the camera's rotation) and a text file's first lines with the message, so every box is known before it appears. Pictures are small copies made on the server, at 400, 800 or 1200 pixels on the longer side for the grid, a pair and one; the first page is drawn 840px wide. They fade into space already kept, over the soft fill, and nothing moves. The original is loaded only in the preview.
- **States, in words on the file, in the line under its name**: a ready file says nothing. "Not on this Mac · 24 MB" while Mail has not downloaded it (always a row, since there is nothing to show). "Saving…" or "Opening…" only after 300ms. "In Downloads" once saved. "Couldn't save" or "Couldn't open" in danger, with "Try again" beside it. After Save all, one toast: "4 files saved to Downloads" with "Show in Finder" on the desktop.
- Every file opens the preview on click, or with Space or Enter when focused, and can still be dragged out to Finder.

### Attachment preview

A file opens over the message, inside the reader pane, with the sidebar and list still beside it; the message under it is left exactly as it was.

- **Top bar**: on the top line, the same height and centre line as the message actions, with a hairline under it. Back; the file name at 600 with what applies under it in 12/16 muted ("Page 2 of 3", "1,800 × 1,200", "240 lines", "9 rows", "Pages document"); then previous and next with "1 of 4" between them, a 20px strong hairline, save and open in another app. Previous, next and the divider are drawn only when the message has more than one file.
- **Content**: a PDF scrolls through every page at the pane's width (980px at most) on the preview ground (`#090909` dark, `#EBEBEB` light), pages on paper 16px apart, drawn by the app with selectable text; pages far from view let their pixels go. A picture fits the pane on the preview ground and a click shows it at full size when it is larger. Text reads on the ground: prose at body size in a 76-character column, source and logs fixed-width and wrapped, CSV as a table with a sticky header and hairline rows. A file that cannot be shown says "ZIP files can't be shown here" with Open in another app and Save as soft buttons; one Mail has not downloaded says "Not on this Mac yet".
- **Strip**: this message's files along the bottom, 84px with a hairline above, 48×60 tiles on the soft fill, radius 7: a small picture for pictures and pages, the type label otherwise. The current one has a 2px primary-text border.
- **Keys**, none printed: Space toggles the preview for the focused file, Escape closes it, left and right step through the files, the vertical keys scroll its content. Closing returns focus to the file in the message. Moving to another conversation closes it, and what it held is let go.

### Conversation order

A conversation follows Mail's own setting for its order ("Show most recent message at the top"). Newest first: the newest message is open right under the subject, and the earlier ones follow as one-line rows, next newest first, unread ones open. An open message followed by anything ends in a hairline, and a run of earlier rows followed by an open message ends in one. Oldest first: earlier rows come first and the newest is open at the bottom, scrolled to the first unread. When Mail's setting cannot be read, newest first. In either order the message shown open as the newest is the one a reply answers by default; a reply to the owner's own message goes to that message's recipients. Text selected in a message replies to that message, and a message link opens its message.

### Composer

To, From and Subject rows, 48px each with a 56px label. Recipients are chips; Cc and Bcc are quiet words at the right that reveal their rows. From shows the account name and address with a chevron and opens a list of every sending identity, the current one checked, filtered by typing. The editor is Tiptap: bold, italic, underline, link, bulleted list and quote, with pasted text taking the surrounding style. In a reply the quoted message is folded behind a small rounded "…" with "Lena's message is included below", and is sent with the reply. The toolbar ends with discard and the soft grey Send.

### Helpers in the reader and list

Each of these is drawn only when it has something to say, in the existing vocabulary.

- **Quick chips**: a code to copy or the one button a message is about, above the body in the attachment chip's shape (soft fill, 36px, radius 8, icon, value in text, a 13px meta word). Nothing on mail without them.
- **Invite card**: a calendar invite above the body, 22px clear of it, at most 672px wide, in the attachment chip's soft fill (radius 8, 12px padding, 14px on the left). A 16px calendar icon, then the title at 500 or, for a reply or a cancellation, what happened ("Hannah Okafor accepted", "Grace Liu cancelled this event") with the title under it in the body colour; the day and time in the owner's zone with the length; then the repeat, the place or meeting link, and who was invited in secondary text, each line only when there is something to say. Requests with a UID and organiser offer inline **Accept**, **Maybe**, and **Decline** pills that send a standard `METHOD:REPLY` calendar response through Maildust's send pipeline and remember the chosen answer. One button at the right, "Add to Calendar" with a calendar-plus, or "Open in Calendar" with a plain calendar for a reply, opens the invite in Calendar under a name taken from its title. A cancellation offers nothing: no button, no place and no meeting link, and its day, time and repeat are struck through in secondary text because they no longer stand. The card stands in for its calendar file, so that file is not shown among the attachments; a row whose newest message is an invite shows a calendar where the paperclip would be.
- **Parcel numbers** are ordinary links in the body.
- **Link status**: the hovered link's address at the reader's bottom left, 13px secondary text on the popover surface, gone when the pointer leaves.
- **Seen line**: a 32px line in the list under what arrived since the user last looked, "Already seen" in 13px secondary with a strong hairline after it. In the inbox it falls only among the ordinary rows, never inside the flagged group, and a row back from a snooze counts as arriving when it came back.
- **Draft marker**: a 13px square-pen in secondary before the attachment marker on a row with an unsent reply.
- **Exact times**: every short or relative time shows the full date and time in the tooltip on hover.
- **Enlarged image**: an image clicked in a message, on the scrim, radius 8 on paper.
- **Recipients in Sent and Drafts**: rows name who the mail went to, with the first recipient's icon.

### Helpers in the composer

- **Recipient suggestions** are ranked by who the user writes to, in the From list's style.
- **People usually included** sit after the recipient chips as quiet secondary words with a plus, chip-shaped on hover.
- **The From warning**: "Usually from …" in 13px secondary at the From row's right, with a "Use it" text button.
- **Concerns before sending**: a strip above the toolbar, divider above it, one 13px sentence each in the read-text colour; Send reads "Send anyway". Holding Option makes it "Send and keep in the inbox" on a reply.
- **The signature** for the From account sits under the editor at reduced strength and is added when the message goes.
- **Attach** opens a small menu on the desktop: choose files, latest screenshot, latest download.
- **Snippets** sit beside Attach in the composer toolbar (⌘;), opening a quiet searchable popover to insert saved reply templates or save the current draft text as a snippet; "Snippets" in the command palette creates, edits, or deletes them without a settings screen.
- **Remind if no reply and Send later** sit quietly in the composer toolbar beside Discard and Send (⌘⇧H and ⌘⇧L), using the same 292px natural-time popover as Snooze. Setting a reminder adds the chosen time quietly beside the bell and registers a follow-up once Mail accepts the message; scheduling a send holds the message on the server on disk and shows it at the top of Inbox and Drafts until it goes out.
- **Links**: the link button, Command-K or a click on linked text opens a card just under that line (above it when there is no room), in the From list's style: the address field and, on an existing link, a 16px unlink icon, "Remove link". Enter applies, an empty address removes the link, Escape returns to the text as it was. An address without a scheme gets `https://`, an email address `mailto:`, any other scheme is refused with "Use a web or email address" in danger under the field. Hovering linked text shows its address in the reader's link status, at the editor's bottom left.

### Settling, deleting and blocking

The inbox holds only what needs the owner. Every email leaves it one of a few ways: settled, flagged, unsubscribed from, answered, or, rarely, deleted.

- **Settle** is the word for what Mail calls archiving, everywhere a person reads it: the tick in the action row, the command, E, "Settled" with Undo, "Settle everything from Riverside Climbing", "3 conversations settled". The mail goes to the account's archive mailbox, as before.
- **The action row** reads settle (a tick), flag, then Unsubscribe as a word on the soft fill when the open email offers a way to unsubscribe, then more. Mark unread and delete are not in the row.
- **More** holds Mark unread (Mark read while anything is unread), Move to mailbox, Move to Junk, the open email's own extras when they apply (settle everything from its sender, plain text or as designed, as sent or in my theme, copy link), then a hairline and Delete.
- **Delete has no button and no key.** It is in More, a row's right-click menu and the command palette, and nowhere else; # and Delete do nothing. It always asks.
- **Two questions, two real answers, no Cancel.** Delete and Unsubscribe ask once, in a small window in the middle of the app on the scrim: the composer surface, radius 14, 22px padding, the title at body size and 600, one sentence in the read-text colour, the answers at the bottom right. The plain answer is a soft button; the main answer is filled in the text colour and is the one Enter gives. Clicking outside or Escape changes nothing.
  - "Delete this email?" (or "Delete 5 emails?"): "Blocking Riverside Climbing means hello@riverside.example cannot reach you again, and their other mail in your inbox is settled.", with "You have emailed Riverside Climbing 5 times." when the owner has written to them, counted from what they sent. Answers: Delete, and Delete and block. When the selection has more than one sender besides the owner, or only the owner wrote it, Delete is the only answer and there is nothing to explain.
  - "Unsubscribe from Riverside Climbing?": "Settling also takes this email and 2 others from them out of your inbox." (without the count when there are none). Answers: Unsubscribe, which leaves the mail where it is, and Unsubscribe and settle, which settles this conversation and the sender's other inbox mail at once and then unsubscribes the way it always has. B, the Unsubscribe button and a row's right-click menu ask the same question.
- **What they say afterwards**, counting only what Mail confirmed: "Moved to Trash" with Undo; "Deleted. Riverside Climbing is blocked" with Undo, which brings the mail back and unblocks only when this delete made the block, and says so when the unblock could not be saved; "Unsubscribed from Riverside Climbing. 3 emails settled" with Undo, which brings the mail back but cannot take the unsubscribe back. A delete Mail refused says so and blocks no one. When the list's page needs the owner, the toast says so and offers the page, and Z still brings the mail back.
- **A question is about what it shows.** It is asked about the list on screen and the exact messages of the open conversation or the picked ones as they were when it was asked for; when they change before it appears it is not asked, and when they change while it is open it closes. Only a fresh press answers it: a held Enter, its repeats and its release do nothing.
- **Replying settles.** Once Mail has taken a reply or reply all, the conversation's messages that were in an inbox when the reply began and still are are settled, never before and never when the send fails. What was there is taken from the conversation as the page showed it when the reply opened; when the page had not loaded it, nothing settles. When anything else of the conversation has reached an inbox since, it still needs the owner and nothing settles; a reply from Sent to a conversation with nothing in an inbox settles nothing. Unsubscribe and settle takes inbox mail only too, and Mail leaves alone, uncounted, anything it no longer finds in an inbox when it acts. A new message and a forward settle nothing. Holding Shift with the send keys, or Option on Send, keeps the conversation in the inbox. An answer brings it back like any new mail.
- **The block list** is Maildust's own, kept with its other state on the Mac: exact addresses in lower case, never a domain, never one of the owner's own addresses. New mail from a blocked address that reaches an inbox after it was blocked goes to Trash on its own, through the same path and turn as a delete, one at a time and at most ten per look, and is left out of the inbox while it does. When its turn comes, last of all before the script goes to Mail, it is checked again, and it is left alone if its sender was unblocked or it is no longer in an inbox; a check that cannot be made, or Mail saying it cannot find a message that is still there, counts as a failure, not a skip. A failure shows the mail in the inbox again at once and it is tried again after 30 seconds, then after 5 minutes; after the third failure it is left in the inbox for good and logged once. Mail waiting for its next try or given up on never takes one of the ten places in a look. A blocked sender never notifies. "Blocked senders" in the command palette lists them; choosing one unblocks it. A block or unblock that cannot be saved changes nothing and says so. There is no settings screen.

### Each account's special mailboxes

Settle, Delete and Junk each need the account's own mailbox for the job, and a setup that settled or deleted into a mailbox keeps doing so. The English names the app always knew (Archive, Trash, Deleted Messages, Deleted Items, Junk, Junk Email, Spam, Sent, Sent Messages, Sent Items, Drafts, and Gmail's own folders) decide first. Only a job none of them gave is filled, in order, from the account's Mailbox Behaviours as macOS keeps them (Archive, Trash and Drafts; the exact path, or the one mailbox matching it ignoring case), then the IMAP special-use flags Mail recorded from the server, then names in German, French, Spanish, Portuguese, Italian and Dutch. Each account has exactly one mailbox per job, the first in Mail's order among equals, and a Gmail account always settles into All Mail.

- **An iCloud or IMAP account with no Archive yet** gets one the first time something is settled there, as Mail does: in Mail's turn the account is searched for its configured archive and every archive name the app knows, and only when none exists is an "Archive" made at the top of the account, in the same step as the move, so a second one is never made. The settle is confirmed in that archive once the index lists it, within six seconds; Undo puts back only a message found there, and a settle that could not be confirmed in time is reported done without Undo. Undo leaves the Archive in place. Exchange keeps its own, Gmail settles into All Mail, and On My Mac is never given a mailbox.
- **An account that truly cannot do it** is told at once, before Mail is asked, and its mail stays where it is: "Couldn't settle · On My Mac has no Archive mailbox.", "Couldn't delete · … has no Trash mailbox.", "Couldn't move to Junk · … has no Junk mailbox.". The other accounts' mail goes ahead. "Mail did not accept the change" is kept for when Mail was asked and refused.
- **Settling from an inbox** moves only the conversation's messages in an inbox; the owner's copies in Sent stay there. From any other place it acts on that place's messages.
- Nothing is shown while every account has what it needs.

### Navigation

Places are text with no icon: Inbox, Snoozed, Settled, Drafts, Sent, Junk, each across every account. Settled is every account's archive mailbox in one list, with the inboxes' mail from before where the inbox starts when that is set. Inbox counts the conversations in it, since everything there needs the owner; Snoozed counts the snoozed ones; Drafts counts drafts; the others show no count. Flagged is not a place: flagged mail is the top of the inbox. G I, G Z, G E, G D, G S and G J go to them, listed only in the shortcuts reference. Choosing an account narrows the current place to it; choosing it again widens back. Double-clicking an account turns its name into a field in place, on the soft fill, with the name selected: Enter or clicking away keeps the new name, Escape leaves it, and an empty name brings back the account's own. The name is Maildust's alone, never written to Mail, and shows in the sidebar, the account marker, the list tabs, search chips, the command palette and the From list. Every other mailbox is reached from the command palette and for moving.

### The inbox shows what needs you

The inbox holds only what the owner still has to deal with, in one order, unified and in each account's inbox alike:

- **Drafts and scheduled sends first, above Flagged.** Unsent local drafts (including drafts queued by local agents while Maildust was closed) and messages scheduled for Send Later lead the inbox above Flagged, separated by a 1px strong hairline 12px tall. Each draft row leads with "Draft" (or "Failed" / "Check Sent" in danger) in semibold primary text beside its recipients, a square-pen marker on the right, and the subject (or first line of text) underneath. Clicking or pressing Enter reopens the draft in the composer right where writing left off; right-clicking offers Continue draft and Discard draft. Scheduled sends lead with "Scheduled" beside their recipients, a clock (and bell if a follow-up reminder is attached) and the send time on the right; clicking cancels the schedule and reopens the message in the composer, and right-clicking offers Edit and cancel schedule, Send now, and Cancel send.
- **Flagged next.** Flagged conversations follow as a group, newest first, then a 1px strong hairline 12px tall, inset to the rows, then everything else, newest first by when it arrived or when it came back from a snooze. Flagging the open conversation moves it into the flagged group at once; unflagging or settling takes it out. The amber flag on the row is the only mark; the group needs no title.
- **Snooze and follow-up reminders.** Snooze is Maildust's own: the mail stays in the inbox on the server and on the owner's phone, and Maildust holds it back until its time. It is kept by the server, keyed by the messages' Message-IDs, so it survives restarts, store resyncs and moves. A snoozed conversation is gone from the inbox, its count and the Dock badge, and waits under Snoozed, soonest first, its wake time where the time goes ("Thu 8:00 AM"). Follow-up reminders ("Remind if no reply") live in the same Snoozed list, showing "If no reply · Thu 8:00 AM" while waiting and returning to Inbox as "No reply" when the time passes without an answer; a reply cancels the reminder automatically, and pressing E on a returned follow-up settles it out of Inbox.
- **The clock**, between Settle and Flag in the reader's action row, and H, open the snooze menu on the open conversation or the picked ones. Inbox mail is snoozed; Sent or Settled conversations outside the inbox can be given a follow-up reminder ("Remind if no reply"), while Trash, Junk and Drafts keep the clock off. It is a floating list 292px wide: a field on top, "Fri 3pm, 2 weeks, Jan 5" as its placeholder and a strong hairline under it, then the times, each a 38px option with its label at the left and its resolved time in secondary text at the right. Typing replaces the times with the one time the entry means, its day in words at the left ("Friday, December 4"), or with nothing when it means nothing. With the field empty: Before it is due, first and chosen, when the one conversation being snoozed is the open one and its email has a deadline at least two days away (8:00 AM the day before); In 2 hours; Tonight (8:00 PM, while it is an hour or more away); Tomorrow (8:00 AM); In 3 days (8:00 AM); Next week (Monday 8:00 AM, the next one when today is Monday). Under Snoozed it ends with Back to inbox (or Cancel reminder for follow-ups). Choosing snoozes, the next conversation opens, and the toast says "Snoozed until Thursday, 8:00 AM" (or "Reminder if no reply, Thursday, 8:00 AM") with Undo. The menu closes when what it would snooze changes. A snooze that could not be saved says "Couldn't snooze" and why, and the conversation stays.
- **Coming back.** A snooze ends at its time, at the server's start when the time passed while the app or the Mac was asleep, when new mail arrives in the conversation, or with Back to inbox. Returning mail posts no notification; new mail notifies as usual. Back in the inbox it sorts by when it came back, so it lands above older ordinary mail, and until it is opened or acted on, or for 30 days, its time slot says why, in the read-text colour: "Back from snooze", or "Back, due tomorrow" / "Back, due today" when it was snoozed to its deadline. It keeps its place while it is open and becomes an ordinary row once the owner moves on, so it never jumps under the cursor. A reply that Mail syncs late, dated before where the inbox starts, lifts a thread that is back to the top again, as if it had just come back. A thread that is back keeps its status while its mail is out of the inbox, so settling it and taking that back, or a mailbox Mail rebuilds, brings it back where it was; Maildust forgets the status once the thread has been in no inbox for 30 days.
- **Deadlines.** When the newest message plainly states a deadline still ahead, from a calendar invite's start or a phrase such as "renew by Friday" or "due December 15" near the top of what the writer wrote, above any quoted message and the signature, one quiet line sits under the subject in 13px secondary: "Due Friday, December 4", "Due tomorrow, …", "Due today, …". A date already past, more than a year away, denied ("not due Friday"), or not right after one of those words is not a deadline, and a written date that does not count never falls back to its weekday; missing one beats inventing one.
- **Automated mail recognition & search filtering.** Automated mail is identified conservatively from Apple Mail's `List-Id` index column and standard automated sender patterns. Automated conversation rows carry a small muted bot badge on the bottom-right corner of the sender's avatar so the inbox stays free of extra filter bars. Search (`/`) supports filtering by `People` or `Automated` (via search chips or `is:people` / `is:automated`). In the command palette, "Notifications: people only" quiets desktop notifications for automated senders without adding a settings screen.
- **Where the inbox starts.** The server keeps one time, next to the snooze book and saved before it applies. With it set, the inbox shows a conversation only when its newest inbox message arrived at or after it, it is flagged, or it is back from a snooze and still marked; snoozed ones stay hidden. Everything older is treated as settled in Maildust: out of the inbox, its count and the Dock badge, listed under Settled and found by search, and still in the inbox on the server and the owner's phone. Nothing is moved, archived or marked. A new message in an old conversation brings it back on its own, since its newest message is recent. Unset, the inbox shows everything. "Inbox: start from zero" (from now) and "Inbox: show everything" in the command palette change it at once, with a toast and Undo; there is no setting for it.
- **Zero.** An empty inbox says "Nothing needs you" in the list at UI size and 600, and under it, when anything is snoozed, "Next back Thursday, 8:00 AM" in 13px secondary. Nothing else; the reader is empty and draws no actions.
- **Waiting for mail.** Someone looking at an empty inbox is usually waiting for something, so while it is on screen and the window is in front, Mail is asked quietly in the background to check for new mail every 4 seconds for 20 seconds without showing a status line. The window coming back to the front starts it again; leaving it stops it. New mail fills the list as usual.

### Search

The search icon or / turns the list title into the query. Results narrow while typing (including `is:people` and `is:automated` tokens, which also work on their own); Enter opens the first. Chips above the results narrow further by people, automated mail, attachment, unread, sender or account, applied by click or by the 1 to 9 keys, with no key printed.

### Engine notices

Quiet blocks at the top of the list, set apart by a hairline: Mail not running (with a button to start it hidden), Automation denied, read-only, reconnecting. A healthy state says nothing.

### Apple Mail in the background

Maildust keeps Apple Mail running as a stripped-down sync engine with no Dock icon, no message viewer windows, and background E-core QoS, so mail keeps arriving while Mail stays out of sight and uses a fraction of its interactive footprint (~104 MB settled vs ~1,080 MB in normal use).

- **Mail not running when Maildust needs it:** start it quietly with `-ApplePersistenceIgnoreState YES`: no Dock icon, not in the app switcher, never activated, no restored windows. Once launched, perform a one-shot on-screen check (falling back to a hidden normal launch if a window appeared), close Mail's default message viewer window so WebKit content renderers exit, and apply background QoS (`taskpolicy -b`) to pin sync onto efficiency cores.
- **Mail already running quietly** gets the same viewer-close and background-QoS treatment on Maildust start; **a Mail running normally with its Dock icon is left untouched** until the person turns Show Apple Mail off.
- **Event-driven lifecycle tracking:** Maildust watches Launch Services (`lsappinfo listen`) instead of polling Mail's PID or refreshing on a timer, detecting crashes, exits, and visibility changes immediately with zero idle wakeups.
- **Event-driven memory reclamation:** when the Mac locks, resumes from sleep, Maildust's hidden window tears down, or the scripting worker retires idle, Maildust checks a quiet Mail's physical footprint (with a 30-minute cooldown and never while a send or compose draft is active). Above 260 MB it closes any reopened viewer windows; if Mail still exceeds 380 MB afterwards, it politely recycles Mail in the background.
- **Mail quit while Maildust runs** stays quit: the list shows the "Mail not running" notice, and its button brings Mail back without its Dock icon. Mail is started only at Maildust's start when it is not running, by that button, and when an action or a send needs it.
- **Show Apple Mail**, in the command palette, is a toggle that reads On while Mail runs as a normal app with its Dock icon, however it got there, and Off while Mail is quiet or not running. Turning it on opens Mail as a normal app in front, restores normal foreground QoS (`taskpolicy -B`), and reports an error if Mail did not come up as a normal app. Turning it off asks Mail to quit the way the Dock's Quit does, waits for its exit notification (up to ten seconds), then starts it quietly as above and reads back what happened. A Mail that does not quit, because it is asking the person something, is left exactly as it is, never killed and never started twice, and the toast says "Apple Mail didn't quit. It may be asking you something." Both directions wait their turn behind any action or send in progress. No key printed, no permanent control.
- **Restart Apple Mail in background**, in the command palette, uses the same polite quit-and-quiet-start path even when Mail is already running quietly, so the person can reclaim memory from a long-lived Mail process without bringing Mail to the foreground.
- **When Maildust quits**, Mail is left running as it is, so mail keeps arriving. Opening a quiet Mail turns it back into a normal app with its Dock icon and window, so nobody is left with a Mail they cannot reach.
- **Sending from a quiet Mail** minimises any viewer windows before the send, as for a hidden Mail, so the send leaves nothing on screen.
- **This relies on an undocumented macOS option**, `_kLSOpenOptionUIElementLaunchKey`, checked before every use. When macOS does not offer it, Mail starts the old way, hidden with its Dock icon, and the reason is logged. That is all a person sees.
- No setting. The fallback is the old behaviour, so there is nothing to turn off.

### New-mail notifications

Maildust posts its own new-mail notifications from the desktop shell, through macOS's notification center, so Focus, Do Not Disturb and the system's per-app settings decide what is shown; there are no notification settings in the app. Apple Mail's own notifications are turned off by the person in the first-run step, so each email notifies once and a click never lands in a hidden Mail.

- **What notifies:** a message that appears in the unified inbox while Maildust runs, unread, not from one of the owner's own sending addresses or a blocked sender, and not in Junk or Trash, including as a label beside the inbox. Every account's inbox counts alike; a message delivered to two of the owner's accounts shares one Message-ID and notifies once.
- **What never notifies:** whatever is in the inbox at the first read after Maildust starts, or after notifications are turned on; mail already read; the owner's own mail; new mail in the conversation that is open while Maildust's window is in front, which the owner sees arrive; and older mail that only comes into view because newer mail left the inbox. When the last read held the full hundred, anything received at or before the oldest of them is below what was read, not new.
- **Bursts:** new mail that arrives together is gathered. Mail received in the last ten minutes is gathered until none has come for 1.5 seconds (5 seconds at most); mail received longer ago, a backlog after sleep or a long sync, until none has come for 10 seconds (a minute at most). Before posting, the inbox is read again and only mail still unread, still in the inbox and still not open in front is posted: a gathering left with one email notifies as that email, with none posts nothing, and two or more become one notification, "12 new emails", "From Ann, Ben and 10 others", that opens the inbox. Only what was posted is remembered as notified.
- **One email's notification:** the sender, the subject and the first words, as the list shows them (the list's cleaned sender name and subject, the row's snippet). Notifications for one conversation stack together. Clicking brings Maildust forward and opens that email, as a message link would, with the window made again if it was closed. Reading the email, here or anywhere, takes its notification away, an earlier run's included while it is among the newest hundred; an earlier run's notifications still open their email when clicked while Maildust runs. Known limit: clicking one while Maildust is not running opens the app but may not open the email.
- **Never twice:** every email that notified, alone or in a count, is remembered across restarts as a short hash of its Message-ID (the newest 2,000), so mail moved out of the inbox and back does not notify again.
- **Where it hangs:** the shell's own connection follows the store's change stream, as the Dock badge does, and after a change that added or changed messages reads the newest hundred inbox messages with the list's own query, with the accounts, mailboxes and block list read fresh each time so a new sending address counts as the owner's at once. A read that fails is tried again three times, from half a second apart. Nothing else polls, and nothing runs before the person has let Maildust notify.
- **Without permission** nothing changes: no notification object is ever made, so macOS never asks on its own.

### First-run onboarding stepper

First-run setup runs as one minimal, centred 404px stepper on the ground, with quiet hairline segments across the steps that apply (omitted when only one step or a problem screen is shown). Each setup screen pairs a short title and lead with one inset plate (`--composer`, 10px radius) whose rows show an empty 18px circle that fills with a check once confirmed. Once an action is confirmed, the step stays on screen showing its check and switches to **Continue** rather than advancing on its own; skipping moves on immediately.

- **Full Disk Access:** shown when macOS denies Mail's store. One row for Maildust (`Privacy & Security › Full Disk Access`), with **Open System Settings** (`main`) and **Quit and reopen** (`plain`). After opening Settings on desktop, **Quit and reopen Maildust** moves into the primary slot. Once access becomes readable live, the circle fills with a check and waits for **Continue**.
- **Notifications for new mail:** shown once on desktop once the store is readable, so someone set up before the step existed still meets it once. Two rows up front: Maildust (`Allow notifications`) and Apple Mail (`Turn off notifications`). Pressing **Allow notifications** triggers macOS's prompt; if declined, it says "Not allowed. You can turn them on later in System Settings, under Notifications." and never asks again; if no answer can be read within 10 seconds, it stops checking and says "macOS didn't confirm the answer. If you chose Allow, you're set." Once granted (or after that wait), Maildust's check fills and **Open Mail settings** becomes the main action to turn off Apple Mail's notifications (read on window focus, never written; where unreadable, **I've turned them off** takes the person's word for it). Once both checks are filled, **Continue** advances; **Continue** or **Skip** is remembered so the step never asks again.
- **Hide Apple Mail:** shown once on desktop when Apple Mail is currently running as a normal app with its Dock icon; skipped silently if Mail is already quiet or stopped. One row for Apple Mail (`Hide from Dock`), with **Hide Apple Mail** (`main`) and **Keep in Dock** (`plain`). Hiding calls the same quiet-Mail path as the Show Apple Mail toggle, fills the check on confirmation, and waits for **Continue**; either outcome is remembered so the step never asks again.
- **Start from zero:** shown once to everyone who has not answered, people set up before the step existed included. Two rows: `Inbox` (`0` with its check circle) and `Settled & search` (`40,568 existing`). **Start from zero** (`main`) sets the inbox start to now, fills the check, and waits for **Continue**; **Keep everything** (`plain`) leaves it unset and continues at once. The server keeps the answer so the step never returns; a failed save says so in danger under the buttons and the step stays. An answer file that cannot be read is set aside under another name, and the step asks again.

## Do's and Don'ts

### Do:

- **Do** keep a message open at all times; open the next one after settling, snoozing, deleting or unsubscribing and settling.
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
