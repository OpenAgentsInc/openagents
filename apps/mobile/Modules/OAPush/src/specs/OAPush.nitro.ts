import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAPush";

@iOS({ language: "swift", implementation: { className: "HybridOAPush" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAPush" } })
export declare class OAPush extends HybridObject {
  /** Returns the device's P-256 SPKI public key encoded as base64url (lazily created in hardware Keychain/KeyStore). */
  static getDevicePublicKeyBase64(): string;
  /** Returns current OS notification permission status ("not_determined" | "denied" | "authorized" | "provisional" | "ephemeral"). */
  static getPermissionStatus(): Promise<string>;
  /** Requests OS notification authorization (alert, badge, sound) and registers for remote notifications. */
  static requestPermission(): Promise<boolean>;
  /** Returns the most recently cached APNs hex token or FCM registration token, or empty string if unavailable. */
  static getPushToken(): Promise<string>;
  /** Registers interactive Lock Screen & Apple Watch categories (`APPROVAL_REQUIRED` with `APPROVE_ACTION` & `DENY_ACTION`) / Android channels. */
  static registerNotificationCategories(): void;
  /**
   * Decrypts a V2 E2EE push envelope JSON (`{ epk, iv, box }`) using this device's hardware-backed
   * P-256 private key. Returns decrypted payload JSON on success or a fail-closed fallback JSON
   * (`{ fallback: true, title: "Agent update", body: "Open OpenAgents to view update" }`) on any error.
   */
  static decryptTestEnvelope(envelopeJson: string): string;
}
