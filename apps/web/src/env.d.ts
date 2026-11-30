import type { DesktopBridge } from "@mailbridge/contracts";

declare global {
  interface Window {
    readonly mailbridgeDesktop?: DesktopBridge;
  }
}
