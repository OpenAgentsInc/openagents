import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/PsiHostLink";

/**
 * Native OpenAgents transport, hardware-backed host vault, `_psionic._tcp` LAN / Tailscale
 * discovery, blind TLS (`OT-14`) host-proof verification, authenticated HTTP + SSE streaming,
 * E2EE push cryptography (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`), and Mode-2 Cloud
 * Mirror vault custody.
 *
 * Complex nested records cross the bridge as canonical JSON strings so the wire schemas stay
 * byte-for-byte compatible with `@openagentsinc/shared` and `#authority` Coax C11 checks.
 */
@iOS({ language: "swift", implementation: { className: "HybridPsiHostLink" } })
@Android({ language: "kotlin", implementation: { className: "HybridPsiHostLink" } })
export declare class PsiHostLink extends HybridObject {
  public constructor();

  /** Returns a JSON array of `PairedHostSummary` records persisted in hardware Keychain/KeyStore. */
  listPairedHostsJson(): string;

  /**
   * Validates and previews a QR payload, `psionic://` pair URL, or manual host+code string
   * against the daemon without redeeming the pairing code yet. Returns JSON.
   */
  previewPairInputJson(rawInput: string): Promise<string>;

  /**
   * Redeems a pairing token/QR/URL, verifies `#authority` Coax candidate URLs & Ed25519 host
   * proof, and stores the `pss1.*` credential in hardware Keychain/KeyStore. Returns JSON.
   */
  redeemPairJson(rawInput: string, deviceName: string | undefined): Promise<string>;

  /** Attempts automatic Tailnet pairing against a discovered `https://` / Tailscale daemon origin. */
  tryTailnetPairJson(baseUrl: string, deviceName: string | undefined): Promise<string>;

  /**
   * Runs parallel `_psionic._tcp` Bonjour + UDP mDNS LAN discovery and Tailscale `utun` probes.
   * Returns a JSON array of discovered host records.
   */
  discoverLanAndTailnetJson(timeoutMs: number): Promise<string>;

  /** Removes a paired host from the hardware vault and clears its runtime state. */
  removePairedHost(hostId: string): void;

  /**
   * Races candidate routes (LAN, Tailnet, Relay) for `targetHostId` (or all paired hosts when
   * omitted) using `#authority` Coax `should_replace_winner`. Returns JSON array of host states.
   */
  raceHostsJson(targetHostId: string | undefined): Promise<string>;

  /** Runs ConnectionDoctor candidate-by-candidate RTT + proof diagnostics for `hostId`. Returns JSON. */
  diagnoseHostJson(hostId: string): Promise<string>;

  /**
   * Executes an authenticated HTTP request against a paired host's winning route (with automatic
   * re-race & blind-TLS proof verification). Returns JSON `{ status, headers, body, routeUrl }`.
   */
  authenticatedRequestJson(
    hostId: string,
    method: string,
    path: string,
    queryJson: string | undefined,
    bodyJson: string | undefined,
    timeoutMs: number | undefined,
  ): Promise<string>;

  /** Opens a native SSE event stream for `hostId`; frames arrive via `setSseFrameListener`. */
  openSseStream(
    streamId: string,
    hostId: string,
    path: string,
    queryJson: string | undefined,
  ): Promise<void>;

  /** Closes an active SSE stream by `streamId`. */
  closeSseStream(streamId: string): void;

  /** Registers or clears the SSE frame listener (receives canonical JSON frame objects). */
  setSseFrameListener(listener: ((frameJson: string) => void) | undefined): void;

  /**
   * Returns JSON `{ publicKeySpkiBase64Url, keyFingerprint, optInRelayOrigin, sealedNotifyUrl,
   * cachedDeviceTokenPresent, cachedEnv }` from hardware Keychain/KeyStore (auto-generating the
   * device's P-256 E2EE push keypair on first access).
   */
  getPushStatusJson(): string;

  /** Persists opt-in E2EE push relay configuration in hardware Keychain/KeyStore. */
  setPushOptInRelay(
    relayOrigin: string | undefined,
    sealedNotifyUrl: string | undefined,
  ): void;

  /** Rotates the APNs/FCM device token on all paired hosts when push opt-in is enabled. */
  rotatePushDeviceToken(tokenHex: string, env: string): Promise<void>;

  /**
   * Decrypts a V2 E2EE push envelope (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`) using the
   * hardware-stored push private key. Returns decrypted `PushPayloadV2` JSON or `undefined`.
   */
  decryptPushEnvelopeJson(envelopeJson: string): string | undefined;

  /** Reads the Mode-2 `CloudVault` JSON from hardware Keychain/KeyStore, or `undefined` in Mode 1. */
  getCloudVaultJson(): string | undefined;

  /** Persists Mode-2 `CloudVault` JSON in hardware Keychain/KeyStore. */
  saveCloudVaultJson(vaultJson: string): void;

  /** Clears Mode-2 `CloudVault` credentials (returns app to strict Mode-1 isolation). */
  clearCloudVault(): void;

  /** Returns (or generates and persists) the 32-byte Mode-2 client sync secret as base64url. */
  getOrCreateClientSyncSecret(): string;
}
