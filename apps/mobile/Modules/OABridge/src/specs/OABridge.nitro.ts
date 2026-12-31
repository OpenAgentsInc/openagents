import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OABridge";

@iOS({ language: "swift", implementation: { className: "HybridOABridge" } })
@Android({ language: "kotlin", implementation: { className: "HybridOABridge" } })
export declare class OABridge extends HybridObject {
  /** Human-readable name of this phone/simulator for paired-device lists. */
  static deviceName(): string;
  /** Reads a UTF-8 string stored in OS Keychain / private storage. */
  static getSecureItem(key: string): string | undefined;
  /** Writes a UTF-8 string into OS Keychain / private storage. */
  static setSecureItem(key: string, value: string): void;
  /** Removes a key from OS Keychain / private storage. */
  static deleteSecureItem(key: string): void;
  /** Discovers local `_psionic._tcp` Bonjour/mDNS hosts and returns JSON array. */
  static discoverLanHosts(timeoutMs: number): Promise<string>;
  /** Performs reverse DNS (PTR) lookup for an IPv4/IPv6 address (e.g. Tailscale 100.x -> *.ts.net) or returns "". */
  static resolveReverseDns(ip: string): Promise<string>;
  /** Copies plain UTF-8 text to the system clipboard. */
  static copyToClipboard(text: string): void;
  /** Triggers subtle native tactile feedback ("light" | "medium" | "success" | "warning" | "error"). */
  static haptic(kind: string): void;
  /** Opens an http(s) URL in the default system browser. */
  static openUrl(url: string): void;
  /** Opens an https(s) URL inside an in-app SFSafariViewController / Chrome Custom Tab (zero WKWebView). */
  static openInAppBrowser(url: string): void;
  /** Registers an app-level callback invoked when the app returns to the foreground. */
  static setOnForeground(callback: (() => void) | undefined): void;
  /** Registers an app-level callback invoked when the app enters the background. */
  static setOnBackground(callback: (() => void) | undefined): void;
  /** Opens the native photo picker and returns JSON `{ name, mimeType, dataBase64, width, height }` or `""` if cancelled. */
  static pickImage(): Promise<string>;
  /** Opens a native QR code camera scanner modal and returns the scanned string or `""` if cancelled. */
  static scanQrCode(): Promise<string>;
  /** Synchronously reads a UTF-8 file relative to app Documents/filesDir (returns undefined if missing). */
  static readDocumentFileSync(relPath: string): string | undefined;
  /** Atomically writes a UTF-8 file relative to app Documents/filesDir (never purgeable Caches). */
  static writeDocumentFile(relPath: string, content: string): void;
}
