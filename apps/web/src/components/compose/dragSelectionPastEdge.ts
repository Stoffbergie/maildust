import { Extension } from "@tiptap/core";
import { Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function clipsOverflow(element: Element): boolean {
  const style = getComputedStyle(element);
  return style.overflowX !== "visible" || style.overflowY !== "visible";
}

function visibleBoxOf(element: HTMLElement): Box {
  const rect = element.getBoundingClientRect();
  let box: Box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (!clipsOverflow(parent)) continue;
    const clip = parent.getBoundingClientRect();
    box = {
      left: Math.max(box.left, clip.left),
      right: Math.min(box.right, clip.right),
      top: Math.max(box.top, clip.top),
      bottom: Math.min(box.bottom, clip.bottom),
    };
  }
  return box;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function positionPastEdge(view: EditorView, x: number, y: number): number | null {
  const editor = view.dom.getBoundingClientRect();
  const visible = visibleBoxOf(view.dom);
  const { doc } = view.state;
  let top = y;
  if (y < visible.top) {
    const textStartsInView = editor.top >= visible.top - 1;
    if (textStartsInView) return Selection.atStart(doc).from;
    top = visible.top + 1;
  }
  if (y > visible.bottom) {
    const textEndsInView = editor.bottom <= visible.bottom + 1;
    if (textEndsInView) return Selection.atEnd(doc).to;
    top = visible.bottom - 1;
  }
  const left = clamp(x, visible.left + 1, visible.right - 1);
  return view.posAtCoords({ left, top })?.pos ?? null;
}

interface Range {
  readonly from: number;
  readonly to: number;
}

const stopDragOf = new WeakMap<EditorView, () => void>();

function stopDrag(view: EditorView) {
  stopDragOf.get(view)?.();
}

function selectionFrom(doc: Node, origin: Range, head: number): Selection {
  if (head < origin.from) return TextSelection.between(doc.resolve(origin.to), doc.resolve(head));
  if (head > origin.to) return TextSelection.between(doc.resolve(origin.from), doc.resolve(head));
  return TextSelection.between(doc.resolve(origin.from), doc.resolve(origin.to));
}

function selectTo(view: EditorView, origin: Range, head: number) {
  const { state } = view;
  const selection = selectionFrom(state.doc, origin, head);
  if (selection.eq(state.selection)) return;
  view.dispatch(state.tr.setSelection(selection).setMeta("pointer", true).scrollIntoView());
}

function followDrag(view: EditorView, startedBesideText: boolean, origin: () => Range) {
  stopDrag(view);
  function extendTo(event: MouseEvent) {
    if ((event.buttons & 1) === 0) {
      stop();
      return;
    }
    const overText = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (overText !== null) {
      if (startedBesideText) selectTo(view, origin(), overText.pos);
      return;
    }
    const head = positionPastEdge(view, event.clientX, event.clientY);
    if (head !== null) selectTo(view, origin(), head);
  }
  function stop() {
    window.removeEventListener("mousemove", extendTo);
    window.removeEventListener("mouseup", stop);
    window.removeEventListener("blur", stop);
    if (stopDragOf.get(view) === stop) stopDragOf.delete(view);
  }
  stopDragOf.set(view, stop);
  window.addEventListener("mousemove", extendTo);
  window.addEventListener("mouseup", stop);
  window.addEventListener("blur", stop);
}

/**
 * A press in the space around the editor's text, such as its padding or under the last line, as
 * a text field takes a press in its own padding: the caret goes to the nearest line's start or end,
 * Shift extends the selection there, and dragging selects from there.
 */
export function pressBesideText(view: EditorView, event: MouseEvent) {
  const position = positionPastEdge(view, event.clientX, event.clientY);
  if (position === null) return;
  view.focus();
  const { state } = view;
  const $position = state.doc.resolve(position);
  const $anchor = event.shiftKey ? state.selection.$anchor : $position;
  const selection = TextSelection.between($anchor, $position);
  view.dispatch(state.tr.setSelection(selection).setMeta("pointer", true));
  const origin = { from: $anchor.pos, to: $anchor.pos };
  followDrag(view, true, () => origin);
}

/**
 * The editor follows a mouse selection only while the pointer is over its text, so a drag that
 * leaves it, into the padding, over the window behind or outside the window, stopped short. This
 * keeps the selection growing to the start or end of the line or the text, as a text field does.
 */
export const DragSelectionPastEdge = Extension.create({
  name: "dragSelectionPastEdge",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        view: (editorView) => ({ destroy: () => stopDrag(editorView) }),
        props: {
          handleDOMEvents: {
            mousedown: (view, event) => {
              stopDrag(view);
              const plainPress = event.button === 0 && !event.metaKey && !event.ctrlKey;
              if (!plainPress) return false;
              const extendedFrom = event.shiftKey ? view.state.selection.anchor : null;
              let pressed: Range | null = null;
              const origin = () => {
                if (extendedFrom !== null) return { from: extendedFrom, to: extendedFrom };
                pressed ??= { from: view.state.selection.from, to: view.state.selection.to };
                return pressed;
              };
              queueMicrotask(origin);
              followDrag(view, false, origin);
              return false;
            },
          },
        },
      }),
    ];
  },
});
