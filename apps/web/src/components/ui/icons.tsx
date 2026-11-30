import type { LucideProps } from "lucide-react";

/** Every action icon: Lucide at 16 px with the design's heavier stroke. */
export const ICON: LucideProps = { size: 16, strokeWidth: 2.2, absoluteStrokeWidth: false };

/** Row markers, drawn smaller beside the time. */
export const MARKER_ICON: LucideProps = { size: 13, strokeWidth: 2.2 };

/** The one custom glyph: a window with a sidebar a third of the way in. */
export function SidebarToggleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="text-secondary">
      <rect
        x="1.75"
        y="2.75"
        width="12.5"
        height="10.5"
        rx="2.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M6 3v10" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
