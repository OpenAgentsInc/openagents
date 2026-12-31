import { OABridge } from "app-oabridge";

export type HapticKind = "light" | "medium" | "success" | "warning" | "error";

/** Safe cross-platform tactile feedback wrapper (no-op outside native runtime). */
export function triggerHaptic(kind: HapticKind = "light"): void {
  try {
    OABridge.haptic(kind);
  } catch {
    // Ignore outside native Nitro runtime.
  }
}

/** Copies UTF-8 text to system clipboard and emits subtle tactile confirmation. */
export function copyTextWithHaptic(text: string): void {
  try {
    OABridge.copyToClipboard(text);
    OABridge.haptic("light");
  } catch {
    // Ignore outside native Nitro runtime.
  }
}

/** Safely opens an external `http(s)` or `mailto:` URL via native OS browser. */
export function openExternalUrl(url: string): void {
  try {
    OABridge.openUrl(url);
  } catch {
    // Ignore outside native Nitro runtime.
  }
}

/** Opens an `http(s)` URL in the native in-app browser sheet (`SFSafariViewController` / Custom Tabs). */
export function openInAppBrowser(url: string): void {
  try {
    OABridge.openInAppBrowser(url);
  } catch {
    openExternalUrl(url);
  }
}
