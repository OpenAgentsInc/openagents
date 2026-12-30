import {
  decodeMirrorBase64Url,
  deriveKekFromPasskeyPrf,
  derivePrfOutputFromClientVaultSecret,
  formatClientSyncRecoveryCode,
  formatUsdCreditsFromMicros,
  mergeHybridWorkspaceInbox,
  openOa3eV3Json,
  parseClientSyncRecoveryCode,
  unwrapMirrorKeyWithKek,
  type CloudMirroredSessionWire,
  type CloudMirrorSummaryPayload,
  type CloudMirrorTranscriptPayload,
  type CloudSandboxSessionInput,
  type DecryptedMirroredSessionView,
  type LivePairedSessionInput,
  type ParsedClientSyncRecoveryCode,
  type UnifiedHybridSessionRow,
} from "@openagentsinc/shared/cloud-mirror.ts";
import type { MobileCloudVaultRecord, PairedHostSummary } from "@openagentsinc/shared/mobile-bridge.ts";
import type { PsiHostLink } from "psi-platform";
import { getPsiHostLink } from "./hostLink.ts";

export type {
  CloudMirroredSessionWire,
  CloudSandboxSessionInput,
  DecryptedMirroredSessionView,
  LivePairedSessionInput,
  MobileCloudVaultRecord,
  ParsedClientSyncRecoveryCode,
  UnifiedHybridSessionRow,
};

export type CloudMirrorMode = "mode1_zero_cloud" | "mode2_cloud_mirror";

export interface CloudAccountSummary {
  readonly mode: CloudMirrorMode;
  readonly configured: boolean;
  readonly accountId?: string | undefined;
  readonly email?: string | undefined;
  readonly label?: string | undefined;
  readonly origin?: string | undefined;
  readonly keyEpoch?: number | undefined;
  readonly hasMirrorKey: boolean;
  readonly balanceUsdMicros: number;
  readonly balanceUsdFormatted: string;
}

export const MODE1_ZERO_CLOUD_SUMMARY: CloudAccountSummary = {
  mode: "mode1_zero_cloud",
  configured: false,
  hasMirrorKey: false,
  balanceUsdMicros: 0,
  balanceUsdFormatted: formatUsdCreditsFromMicros(0),
};

/**
 * Strict Mode-1-isolated `OA3E v3` Cloud Mirror controller.
 *
 * Isolation guarantee: reads Mode-2 vault strictly from hardware Keychain/KeyStore via
 * `PsiHostLink.getCloudVaultJson()`. When `null` / `undefined`, the app stays in strict Mode 1
 * (`mode1_zero_cloud`) and makes ZERO cloud network calls.
 */
export class CloudMirrorRuntime {
  private readonly hostLinkProvider: () => PsiHostLink;

  constructor(hostLinkProvider: () => PsiHostLink = getPsiHostLink) {
    this.hostLinkProvider = hostLinkProvider;
  }

  private get native(): PsiHostLink {
    return this.hostLinkProvider();
  }

  /** Reads the persisted Mode-2 vault record, or `null` in strict Mode-1 zero-cloud mode. */
  readCloudVault(): MobileCloudVaultRecord | null {
    let raw: string | undefined;
    try {
      raw = this.native.getCloudVaultJson();
    } catch {
      return null;
    }
    if (!raw || raw.trim().length === 0) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<MobileCloudVaultRecord>;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.accountId !== "string" ||
        parsed.accountId.trim().length === 0 ||
        typeof parsed.accessToken !== "string" ||
        parsed.accessToken.trim().length === 0
      ) {
        return null;
      }
      return {
        accountId: parsed.accountId.trim(),
        email: typeof parsed.email === "string" ? parsed.email : "",
        label: typeof parsed.label === "string" ? parsed.label : parsed.email ?? "Cloud Mirror",
        origin: typeof parsed.origin === "string" ? parsed.origin : "",
        accessToken: parsed.accessToken,
        refreshToken: typeof parsed.refreshToken === "string" ? parsed.refreshToken : undefined,
        expiresAtMs: typeof parsed.expiresAtMs === "number" ? parsed.expiresAtMs : undefined,
        mirrorKeyBase64Url:
          typeof parsed.mirrorKeyBase64Url === "string" ? parsed.mirrorKeyBase64Url : undefined,
        clientSyncSecretBase64Url:
          typeof parsed.clientSyncSecretBase64Url === "string"
            ? parsed.clientSyncSecretBase64Url
            : undefined,
        keyEpoch: typeof parsed.keyEpoch === "number" ? parsed.keyEpoch : undefined,
        balanceUsdMicros:
          typeof parsed.balanceUsdMicros === "number" ? parsed.balanceUsdMicros : undefined,
      };
    } catch {
      return null;
    }
  }

  /** Returns current Mode-1 / Mode-2 status without ever initiating network traffic. */
  getCloudAccountSummary(): CloudAccountSummary {
    const vault = this.readCloudVault();
    if (!vault) {
      return MODE1_ZERO_CLOUD_SUMMARY;
    }
    const balanceUsdMicros =
      typeof vault.balanceUsdMicros === "number" && Number.isFinite(vault.balanceUsdMicros)
        ? Math.max(0, vault.balanceUsdMicros)
        : 0;
    const hasMirrorKey =
      typeof vault.mirrorKeyBase64Url === "string" && vault.mirrorKeyBase64Url.trim().length > 0;

    return {
      mode: "mode2_cloud_mirror",
      configured: true,
      accountId: vault.accountId,
      email: vault.email || undefined,
      label: vault.label || undefined,
      origin: vault.origin || undefined,
      keyEpoch: vault.keyEpoch,
      hasMirrorKey,
      balanceUsdMicros,
      balanceUsdFormatted: formatUsdCreditsFromMicros(balanceUsdMicros),
    };
  }

  /** Saves Mode-2 vault credentials into hardware Keychain/KeyStore and returns updated summary. */
  saveCloudVault(vault: MobileCloudVaultRecord): CloudAccountSummary {
    this.native.saveCloudVaultJson(JSON.stringify(vault));
    return this.getCloudAccountSummary();
  }

  /** Clears Mode-2 vault credentials, returning immediately to strict Mode-1 zero-cloud isolation. */
  clearCloudVault(): CloudAccountSummary {
    this.native.clearCloudVault();
    return MODE1_ZERO_CLOUD_SUMMARY;
  }

  /** Returns (or generates and stores) the 32-byte client sync secret (base64url). */
  getOrCreateClientSyncSecret(): string {
    return this.native.getOrCreateClientSyncSecret();
  }

  /** Formats an `oasync1.*` recovery code from hardware-stored sync secret and optional mirror key. */
  exportClientSyncRecoveryCode(): string | null {
    const vault = this.readCloudVault();
    if (!vault) return null;
    const secretB64 = vault.clientSyncSecretBase64Url ?? this.getOrCreateClientSyncSecret();
    const clientSecret32 = decodeMirrorBase64Url(secretB64);
    if (clientSecret32.byteLength !== 32) return null;

    const mirrorKey32 =
      vault.mirrorKeyBase64Url && vault.mirrorKeyBase64Url.trim().length > 0
        ? decodeMirrorBase64Url(vault.mirrorKeyBase64Url)
        : undefined;

    return formatClientSyncRecoveryCode({
      clientSecret32,
      ...(mirrorKey32 && mirrorKey32.byteLength === 32 ? { mirrorKey32 } : {}),
      ...(vault.keyEpoch !== undefined ? { keyEpoch: vault.keyEpoch } : {}),
    });
  }

  /** Parses an `oasync1.*` or `psioniccode://` recovery code locally (zero network). */
  parseRecoveryCode(raw: string): ParsedClientSyncRecoveryCode | null {
    return parseClientSyncRecoveryCode(raw);
  }

  /**
   * Unwraps a Mode-2 `OA3E v3` mirror key using either a Passkey PRF output or the hardware-stored
   * client sync secret. Returns `null` in Mode 1 without making any network calls.
   */
  async unwrapAccountMirrorKey(options: {
    readonly wrappedKeyBase64Url: string;
    readonly ivBase64Url: string;
    readonly prfSaltBase64Url: string;
    readonly prfOutputBytes?: Uint8Array | undefined;
  }): Promise<Uint8Array | null> {
    const vault = this.readCloudVault();
    if (!vault) return null;

    const prfSalt = decodeMirrorBase64Url(options.prfSaltBase64Url);
    const prfOutput =
      options.prfOutputBytes ??
      (await derivePrfOutputFromClientVaultSecret(
        decodeMirrorBase64Url(vault.clientSyncSecretBase64Url ?? this.getOrCreateClientSyncSecret()),
        prfSalt,
      ));

    const kek32 = await deriveKekFromPasskeyPrf(prfOutput, prfSalt);
    return unwrapMirrorKeyWithKek({
      wrappedKeyBase64Url: options.wrappedKeyBase64Url,
      ivBase64Url: options.ivBase64Url,
      kek32,
      accountId: vault.accountId,
    });
  }

  /**
   * Decrypts an `OA3E v3` mirrored session wire record locally using the stored Mode-2 mirror key
   * (or an explicitly supplied 32-byte key). Returns `null` in strict Mode 1.
   */
  async decryptMirroredSession(
    wire: CloudMirroredSessionWire,
    overrideMirrorKey32?: Uint8Array,
  ): Promise<DecryptedMirroredSessionView | null> {
    let sessionKey32 = overrideMirrorKey32;
    if (!sessionKey32) {
      const vault = this.readCloudVault();
      if (!vault || !vault.mirrorKeyBase64Url) {
        return null;
      }
      sessionKey32 = decodeMirrorBase64Url(vault.mirrorKeyBase64Url);
    }
    if (sessionKey32.byteLength !== 32) {
      throw new Error(`Invalid OA3E v3 mirror key length (${sessionKey32.byteLength} bytes).`);
    }

    const summary = await openOa3eV3Json<CloudMirrorSummaryPayload>({
      wireBase64Url: wire.oa3eSummaryWire,
      sessionId: wire.originSessionId,
      sessionKey32,
    });

    let transcriptItems: DecryptedMirroredSessionView["items"] = [];
    if (wire.oa3eTranscriptWire && wire.oa3eTranscriptWire.trim().length > 0) {
      const transcript = await openOa3eV3Json<CloudMirrorTranscriptPayload>({
        wireBase64Url: wire.oa3eTranscriptWire,
        sessionId: wire.originSessionId,
        sessionKey32,
      });
      transcriptItems = transcript.items;
    }

    return {
      originHostId: wire.originHostId,
      originSessionId: wire.originSessionId,
      hostName: wire.hostName,
      platform: wire.platform,
      harness: wire.harness,
      title: summary.title,
      cwd: summary.cwd,
      gitBranch: summary.gitBranch,
      gitRepoUrl: summary.gitRepoUrl,
      model: summary.model,
      status: summary.status,
      turns: summary.turns,
      latestSeq: Math.max(wire.latestSeq, summary.latestSeq),
      updatedAt: summary.updatedAt,
      updatedAtMs: wire.updatedAtMs,
      items: transcriptItems,
      handoffCheckpoint: wire.handoffCheckpoint,
      continuedConversationId: wire.continuedConversationId,
    };
  }

  /**
   * Deduplicates and merges Mode-1 direct `ServerLink` sessions with decrypted Mode-2 mirrored
   * sessions and Cloud Sandbox sessions by canonical `(originHostId, originSessionId)`.
   *
   * In Mode 1 (unconfigured vault), mirrored and cloud sandbox inputs are ignored so Mode-1
   * direct paired sessions remain 100% isolated.
   */
  mergeInboxWithMirrored(input: {
    readonly pairedHosts: ReadonlyArray<
      Pick<PairedHostSummary, "hostId" | "displayName" | "reachability" | "activeRouteKind">
    >;
    readonly liveSessions: ReadonlyArray<LivePairedSessionInput>;
    readonly mirroredSessions: ReadonlyArray<DecryptedMirroredSessionView>;
    readonly cloudSandboxSessions?: ReadonlyArray<CloudSandboxSessionInput> | undefined;
  }): ReadonlyArray<UnifiedHybridSessionRow> {
    const isMode2 = this.readCloudVault() !== null;
    return mergeHybridWorkspaceInbox({
      pairedHosts: input.pairedHosts,
      liveSessions: input.liveSessions,
      mirroredSessions: isMode2 ? input.mirroredSessions : [],
      cloudSandboxSessions: isMode2 ? input.cloudSandboxSessions : [],
    });
  }
}

export const cloudMirror = new CloudMirrorRuntime();

export const getCloudAccountSummary = (): CloudAccountSummary =>
  cloudMirror.getCloudAccountSummary();

export const decryptMirroredSession = (
  wire: CloudMirroredSessionWire,
  overrideMirrorKey32?: Uint8Array,
): Promise<DecryptedMirroredSessionView | null> =>
  cloudMirror.decryptMirroredSession(wire, overrideMirrorKey32);

export const mergeInboxWithMirrored = (input: {
  readonly pairedHosts: ReadonlyArray<
    Pick<PairedHostSummary, "hostId" | "displayName" | "reachability" | "activeRouteKind">
  >;
  readonly liveSessions: ReadonlyArray<LivePairedSessionInput>;
  readonly mirroredSessions: ReadonlyArray<DecryptedMirroredSessionView>;
  readonly cloudSandboxSessions?: ReadonlyArray<CloudSandboxSessionInput> | undefined;
}): ReadonlyArray<UnifiedHybridSessionRow> => cloudMirror.mergeInboxWithMirrored(input);
