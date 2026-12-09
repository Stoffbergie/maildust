import type { DesktopWindowActivity } from "@maildust/contracts";

type Listener = (activity: DesktopWindowActivity) => void;

const listeners = new Set<Listener>();
let initialized = false;
let current: DesktopWindowActivity = { focused: true, hidden: false, fullScreen: false };
let mainFocused = true;
let mainHidden = false;
let mainFullScreen = false;

function readBrowserActivity(): DesktopWindowActivity {
  if (typeof document === "undefined") return { focused: true, hidden: false, fullScreen: false };
  const hidden = document.hidden;
  const inFrame = document.activeElement?.tagName === "IFRAME";
  const focused = !hidden && (document.hasFocus() || inFrame);
  return { focused, hidden, fullScreen: false };
}

function update(next: DesktopWindowActivity): void {
  if (
    current.focused === next.focused &&
    current.hidden === next.hidden &&
    current.fullScreen === next.fullScreen
  ) {
    return;
  }
  current = next;
  for (const listener of listeners) listener(next);
}

function recomputeDesktopActivity(): void {
  const hidden = mainHidden || (typeof document !== "undefined" && document.hidden);
  update({ focused: mainFocused && !hidden, hidden, fullScreen: mainFullScreen });
}

function ensureInitialized(): void {
  if (initialized || typeof window === "undefined" || typeof document === "undefined") return;
  initialized = true;
  current = readBrowserActivity();
  mainFocused = current.focused;
  mainHidden = current.hidden;
  mainFullScreen = current.fullScreen;
  const desktop = window.maildustDesktop;
  if (desktop !== undefined) {
    desktop.onWindowActivity((activity) => {
      mainFocused = activity.focused;
      mainHidden = activity.hidden;
      mainFullScreen = activity.fullScreen;
      recomputeDesktopActivity();
    });
    document.addEventListener("visibilitychange", recomputeDesktopActivity);
    return;
  }
  const onFocus = () => update({ focused: true, hidden: document.hidden, fullScreen: false });
  const onBlur = () => {
    if (document.activeElement?.tagName === "IFRAME") return;
    update({ focused: false, hidden: document.hidden, fullScreen: false });
  };
  const onVisibility = () => update(readBrowserActivity());
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onVisibility);
}

/** Current focus and visibility state of the app window, ignoring focus moves into message iframes. */
export function getWindowActivity(): DesktopWindowActivity {
  ensureInitialized();
  return current;
}

export function isWindowHidden(): boolean {
  return getWindowActivity().hidden;
}

export function isWindowFullScreen(): boolean {
  return getWindowActivity().fullScreen;
}

export function subscribeWindowActivity(listener: Listener): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
