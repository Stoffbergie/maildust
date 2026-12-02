import type { DesktopBridge } from "@maildust/contracts";

declare global {
  interface Window {
    readonly maildustDesktop?: DesktopBridge;
  }
}
