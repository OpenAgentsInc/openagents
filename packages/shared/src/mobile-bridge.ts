export const PSIONIC_MOBILE_BRIDGE_SCHEMA_V1 = "oa.psionic.mobile.v1" as const
export const PSIONIC_MOBILE_PMU1_SCHEMA_V1 = "oa.psionic.mobile.pmu1.v1" as const

export const PSIONIC_MOBILE_RPC_METHODS = [
  "boot.getInitSnapshot",
  "boot.markInteractive",
  "core.ping",
  "device.haptic",
  "hosts.list",
  "hosts.previewPair",
  "hosts.redeemPair",
  "hosts.remove",
  "hosts.race",
  "hosts.diagnose",
  "hosts.discoverLan",
  "media.pickAttachments",
  "pair.scanQr",
  "search.fuzzyRank",
  "share.drainPending",
  "transport.request",
  "transport.openSse",
  "transport.closeSse",
  "ota.getStatus",
  "ota.checkAndStage",
  "ota.applyStaged",
  "auth.startOAuthPkce",
  "auth.passkeyPrf",
  "auth.cloudVault",
  "preview.open",
  "preview.close",
  "voice.startDuplex",
  "voice.stopDuplex",
  "liveActivity.update",
  "device.openExternalUrl",
  "device.shareFile"
] as const

export type MobileBridgeRpcMethod = (typeof PSIONIC_MOBILE_RPC_METHODS)[number]

export type CandidateRouteKind = "lan" | "tailscale" | "blind_tunnel" | "custom"

export interface CandidateRouteUrl {
  readonly kind: CandidateRouteKind
  readonly url: string
}

export type HostReachability = "connected" | "reconnecting" | "offline" | "auth_expired"

export interface PairedHostSummary {
  readonly hostId: string
  readonly displayName: string
  readonly authority: string
  readonly platform: string
  readonly version: string
  readonly deviceId: string
  readonly expiresAt: string
  readonly candidateUrls: ReadonlyArray<CandidateRouteUrl>
  readonly activeUrl?: string | undefined
  readonly activeRouteKind?: CandidateRouteKind | undefined
  readonly rttMs?: number | undefined
  readonly reachability: HostReachability
  readonly lastSeenAt?: string | undefined
  readonly lastError?: string | undefined
}

export interface PendingPairPreview {
  readonly rawInput: string
  readonly authority: string
  readonly sanitizedName: string
  readonly code: string
  readonly confirmationCode?: string | undefined
  readonly candidateUrls: ReadonlyArray<CandidateRouteUrl>
  readonly redeemUrl: string
  readonly hostPublicKeySpki?: string | undefined
}

export interface DiscoveredLanHost {
  readonly serverId: string
  readonly hostName: string
  readonly version: string
  readonly host: string
  readonly port: number
  readonly url: string
}

export interface DoctorCheckProbe {
  readonly url: string
  readonly kind: CandidateRouteKind
  readonly status: "ok" | "auth_failed" | "unreachable" | "local_network_denied" | "timeout"
  readonly rttMs?: number | undefined
  readonly detail: string
}

export interface HostDoctorReport {
  readonly hostId: string
  readonly stage1Issues: ReadonlyArray<string>
  readonly vpnActive: boolean
  readonly networkType: string
  readonly probes: ReadonlyArray<DoctorCheckProbe>
}

export interface MobileSessionDeepLink {
  readonly uri: string
  readonly hostId?: string | undefined
  readonly sessionId: string
}

export interface MobileInitSnapshot {
  readonly schema: typeof PSIONIC_MOBILE_BRIDGE_SCHEMA_V1
  readonly os: "ios" | "android" | "web"
  readonly appVersion: string
  readonly buildNumber: string
  readonly delivery: "embedded" | "hmr" | "browser"
  readonly initialSeq: number
  readonly pendingPairUri?: string | undefined
  readonly pendingSessionUri?: string | undefined
}

export interface MobileSseFrameEvent {
  readonly streamId: string
  readonly hostId: string
  readonly kind: "open" | "event" | "error" | "closed"
  readonly eventType?: string | undefined
  readonly lastEventId?: string | undefined
  readonly data?: string | undefined
  readonly error?: string | undefined
}

export interface MobileNetworkChangeEvent {
  readonly networkType: string
  readonly vpnActive: boolean
}

export interface MobileFuzzyMatch {
  readonly value: string
  readonly index: number
  readonly score: number
}

export interface MobileOtaStatus {
  readonly schema: typeof PSIONIC_MOBILE_PMU1_SCHEMA_V1
  readonly bootSlot: "embedded" | "active_ota" | "staged_ota"
  readonly embeddedGeneration: number
  readonly activeGeneration: number
  readonly stagedGeneration: number
  readonly stagedStrikes: number
  readonly quarantinedGenerations: ReadonlyArray<number>
  readonly runtimeFingerprint: string
  readonly feedUrl?: string | undefined
  readonly lastCheckedAt?: string | undefined
  readonly lastError?: string | undefined
}

export interface MobileOtaStageResult {
  readonly updated: boolean
  readonly stagedGeneration: number
  readonly downloadedBlobs: number
  readonly reusedCachedBlobs: number
  readonly downloadedBytes: number
  readonly status: MobileOtaStatus
}

export interface MobileOtaApplyResult {
  readonly applied: boolean
  readonly activeGeneration: number
  readonly deferredReason?: string | undefined
  readonly status: MobileOtaStatus
}

export type MobileAttachmentSourceKind = "library" | "camera" | "files"

export interface MobilePickedAttachment {
  readonly id: string
  readonly fileName: string
  readonly mediaType: string
  readonly base64Data: string
  readonly byteLength: number
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly exifStripped?: boolean | undefined
}

export interface MobilePendingShareItem {
  readonly shareId: string
  readonly hostId: string
  readonly sessionId: string
  readonly clientMessageId: string
  readonly isNewSession: boolean
  readonly sessionTitle?: string | undefined
  readonly prompt: string
  readonly attachments: ReadonlyArray<MobilePickedAttachment>
  readonly createdAtMs: number
}

export interface MobileCloudVaultRecord {
  readonly accountId: string
  readonly email: string
  readonly label: string
  readonly origin: string
  readonly accessToken: string
  readonly refreshToken?: string | undefined
  readonly expiresAtMs?: number | undefined
  readonly mirrorKeyBase64Url?: string | undefined
  readonly clientSyncSecretBase64Url?: string | undefined
  readonly keyEpoch?: number | undefined
  readonly balanceUsdMicros?: number | undefined
}

export type LiveActivityTurnPhase =
  | "running"
  | "waiting_approval"
  | "completed"
  | "error"
  | "dismiss"

export interface MobileVoiceDuplexEvent {
  readonly kind: "state" | "vad" | "barge_in" | "transcript" | "audio_out" | "error"
  readonly state?: "idle" | "listening" | "thinking" | "speaking" | "muted" | undefined
  readonly micRmsQ15?: number | undefined
  readonly speakerRefRmsQ15?: number | undefined
  readonly latencyMs?: number | undefined
  readonly text?: string | undefined
  readonly interim?: boolean | undefined
  readonly error?: string | undefined
}

export interface MobileBridgeRpcParams {
  readonly ts?: number | undefined
  readonly seq?: number | undefined
  readonly style?: "light" | "medium" | "heavy" | undefined
  readonly rawInput?: string | undefined
  readonly deviceName?: string | undefined
  readonly hostId?: string | undefined
  readonly method?: "GET" | "POST" | "PUT" | "DELETE" | undefined
  readonly path?: string | undefined
  readonly query?: Readonly<Record<string, string>> | string | undefined
  readonly body?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly timeoutMs?: number | undefined
  readonly streamId?: string | undefined
  readonly candidates?: ReadonlyArray<string> | undefined
  readonly limit?: number | undefined
  readonly feedUrl?: string | undefined
  readonly voiceActive?: boolean | undefined
  readonly turnActive?: boolean | undefined
  readonly approvalPending?: boolean | undefined
  readonly hasUnsentDraft?: boolean | undefined
  readonly source?: MobileAttachmentSourceKind | undefined
  readonly maxItems?: number | undefined
  readonly authorizeUrl?: string | undefined
  readonly callbackScheme?: string | undefined
  readonly rpId?: string | undefined
  readonly accountId?: string | undefined
  readonly prfSaltBase64Url?: string | undefined
  readonly credentialId?: string | undefined
  readonly preferHardwarePasskey?: boolean | undefined
  readonly clientSyncSecretBase64Url?: string | undefined
  readonly vaultAction?: "get" | "set" | "clear" | undefined
  readonly cloudVault?: MobileCloudVaultRecord | undefined
  readonly ticketUrl?: string | undefined
  readonly sessionID?: string | undefined
  readonly gatewayUrl?: string | undefined
  readonly voiceName?: string | undefined
  readonly echoTailMs?: number | undefined
  readonly noiseFloorRms?: number | undefined
  readonly reason?: string | undefined
  readonly title?: string | undefined
  readonly phase?: LiveActivityTurnPhase | undefined
  readonly stepLabel?: string | undefined
  readonly stepNumber?: number | undefined
  readonly totalSteps?: number | undefined
  readonly deepLinkUrl?: string | undefined
  readonly url?: string | undefined
  readonly text?: string | undefined
  readonly fileName?: string | undefined
  readonly base64Data?: string | undefined
  readonly mediaType?: string | undefined
}

export interface MobileBridgeRpcResult {
  readonly ok?: boolean | undefined
  readonly seq?: number | undefined
  readonly source?: string | undefined
  readonly hosts?: ReadonlyArray<PairedHostSummary> | undefined
  readonly preview?: PendingPairPreview | undefined
  readonly host?: PairedHostSummary | undefined
  readonly doctor?: HostDoctorReport | undefined
  readonly discoveredHosts?: ReadonlyArray<DiscoveredLanHost> | undefined
  readonly qrUri?: string | undefined
  readonly status?: number | undefined
  readonly body?: string | undefined
  readonly streamId?: string | undefined
  readonly matches?: ReadonlyArray<MobileFuzzyMatch> | undefined
  readonly ota?: MobileOtaStatus | undefined
  readonly otaStage?: MobileOtaStageResult | undefined
  readonly otaApply?: MobileOtaApplyResult | undefined
  readonly attachments?: ReadonlyArray<MobilePickedAttachment> | undefined
  readonly shares?: ReadonlyArray<MobilePendingShareItem> | undefined
  readonly callbackUrl?: string | undefined
  readonly prfOutputBase64Url?: string | undefined
  readonly credentialId?: string | undefined
  readonly cloudVault?: MobileCloudVaultRecord | null | undefined
  readonly active?: boolean | undefined
  readonly aecEnabled?: boolean | undefined
  readonly sampleRateHz?: number | undefined
  readonly endpoint?: string | undefined
  readonly activityActive?: boolean | undefined
  readonly throttled?: boolean | undefined
  readonly openedUrl?: string | undefined
  readonly shared?: boolean | undefined
  readonly pendingPairUri?: string | undefined
  readonly pendingSessionUri?: string | undefined
}
