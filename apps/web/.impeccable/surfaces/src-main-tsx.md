---
version: 1
slug: "src-main-tsx"
primary_target: "src/main.tsx"
related_targets: []
---

# Mail: the whole app window

Scope: the Mailbridge app window (inbox, conversation, compose, palette, navigation panel). Mode: Operate.

Audience and task: the owner triages and answers mail from several accounts at speed, from the keyboard. Important states: unread, selected, picked, empty split, searching, sending inside the undo window, and every engine problem (Full Disk Access, Mail not running, Automation denied, read-only, reconnecting).

Constraints: the interaction model of a keyboard-driven mail client the owner admires, never its identity. Unified inbox first. Places: Inbox, Flagged, Drafts, Sent, quiet Junk. Inset macOS title bar.

## Direction contract

THESIS: One focused column that the keyboard drives end to end. It refuses the three-pane mail layout (permanent sidebar, list, reading pane) and the toolbar of icon buttons above a message.

OWN-WORLD: Restrained and typographic. One system sans at a tight 1.15 scale with generous line height; neutrals tinted cool; a single ink-blue accent reserved for the keyboard's position, the unread mark and the primary action. Rows are lines of type, not cards; hairlines only where they separate. Keys are drawn as small quiet keycaps. Light and dark follow the system.

STORY: The owner opens on the unified inbox, moves with J and K, opens with Enter, marks done with E and lands on the next conversation, replies by starting to type, and learns every shortcut from the hint rail and the command palette.

FIRST VIEWPORT: A 52px title row: traffic lights, the place name, split tabs inline after it, search on the right. Below, a centred column up to 960px of one-line 36px rows: sender, subject and muted snippet, date. The keyboard's row carries an accent tint. A 32px hint rail along the bottom shows the shortcuts for what is on screen; the primary action is the keyboard itself.

FORM: pinned by the owner's brief. seed: none (pinned). "One focused column, not three panes." "Restrained and typographic: one clean sans, generous line height, mostly monochrome with a single accent, light and dark themes following the system."

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
