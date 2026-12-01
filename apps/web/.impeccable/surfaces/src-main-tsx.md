---
version: 1
slug: "src-main-tsx"
primary_target: "src/main.tsx"
related_targets: []
---

# Mail: the whole app window

Scope: the Mailbridge app window (sidebar, list, message, composer, palette). Mode: Operate.

Audience and task: the owner triages and answers mail from several accounts at speed, from the keyboard. Important states: unread, open, picked, searching, an empty place, sending inside the undo window, and every engine problem (Full Disk Access, Mail not running, Automation denied, read-only, reconnecting).

Constraints: the owner's approved design is the contract (`DESIGN.md`; source pictures and values were read from the design file). Unified places first. No printed shortcuts. Inset macOS title bar.

## Direction contract

THESIS: Three quiet panes on one dark ground that the keyboard drives end to end, with a message always open. It refuses cards, raised surfaces, hover actions, printed shortcuts and any status without a job.

OWN-WORLD: One true-neutral ground #0A0A0A, a hover step #121212, a soft fill #171717, hairlines on the hover step, a ladder of neutral greys from #EEEEEE to #858585, and amber #F2A93B only for a flag. Unread is weight, not colour. Hanken Grotesk throughout. Icons only for actions, Lucide 16px at a 2.2 stroke. Light theme derived from the same steps.

STORY: The owner opens on the unified inbox with the newest conversation already open, moves with J and K, archives with E and lands on the next, replies by starting to type into one composer window, and finds anything else in the command palette.

FIRST VIEWPORT: 208px sidebar (places, then accounts), 404px list of 52px two-line rows, the message filling the rest; one 56px top line across all three carrying the window buttons and sidebar toggle, the list title with search and new message, and the message actions (left: archive, delete, flag, unread, more; right: reply, reply all, forward).

FORM: pinned by the owner's approved design. seed: none (pinned). "Message always open is a must." "Keyboard hints remove that completely."

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
