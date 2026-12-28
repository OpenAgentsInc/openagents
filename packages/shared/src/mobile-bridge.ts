export const PSIONIC_MOBILE_BRIDGE_SCHEMA_V1 = "oa.psionic.mobile.v1" as const
export const PSIONIC_MOBILE_PMU1_SCHEMA_V1 = "oa.psionic.mobile.pmu1.v1" as const
export const PSIONIC_MOBILE_ZEALOT_BENCH_SCHEMA_V1 = "oa.psionic.mobile.zealot-bench.v1" as const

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
  "media.listRecentPhotos",
  "media.pickRecentPhoto",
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
  "device.shareFile",
  "zealot.getStatus",
  "zealot.download",
  "zealot.load",
  "zealot.unload",
  "zealot.deleteModel",
  "zealot.probe",
  "zealot.runBench",
  "gpu.surface.set",
  "pair.openNative",
  "voice.getStatus",
  "voice.prepareModel",
  "voice.deleteModel",
  "voice.dictationStart",
  "voice.dictationFinish",
  "voice.dictationCancel",
  "voice.setVocabulary"
] as const

export type MobileBridgeRpcMethod = (typeof PSIONIC_MOBILE_RPC_METHODS)[number]

export const PSIONIC_MOBILE_PERSONAL_CAPABILITIES = [
  "calendar",
  "reminders",
  "contacts",
  "location",
  "timers"
] as const

export type MobilePersonalCapability = (typeof PSIONIC_MOBILE_PERSONAL_CAPABILITIES)[number]

export interface MobilePersonalCapabilityResult {
  readonly capability: MobilePersonalCapability
  readonly action: string
  readonly events?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly event?: Readonly<Record<string, unknown>> | undefined
  readonly reminders?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly reminder?: Readonly<Record<string, unknown>> | undefined
  readonly contacts?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly location?: Readonly<Record<string, unknown>> | undefined
  readonly timers?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly timer?: Readonly<Record<string, unknown>> | undefined
  readonly cancelled?: boolean | undefined
  readonly source?: "ios_native" | "android_native" | "browser_fallback" | undefined
}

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

export interface MobilePsb1ContinuationPayload {
  readonly schemaVersion: 1
  readonly runtimeFingerprint: string
  readonly schemaWatermark: string
  readonly composerDraft: string
  readonly scrollOffsetPt: number
  readonly scrollOffsetPx?: number | undefined
  readonly isFollowingTail: boolean
  readonly activeSessionCursor?: string | undefined
  readonly activeSessionId?: string | undefined
  readonly activeHostId?: string | undefined
}

export interface MobileAppleFmRecapResult {
  readonly schema: string
  readonly text: string
  readonly source: "foundation_models" | "deterministic_fallback"
  readonly kind: string
  readonly elapsedMs: number
}

export interface MobileEdgeDecoderStatus {
  readonly schema: string
  readonly loaded: boolean
  readonly modelId: string
  readonly quantFormat: string
  readonly packBytes: number
  readonly trunkGpuBytes: number
  readonly pleMmapBytes: number
  readonly wiredGpuPleBytes: number
  readonly dirtyGpuBytes: number
  readonly safeBudgetBytes: number
  readonly maxSafeCtxTokens: number
  readonly bgDrainCount: number
  readonly lastDrainMs: number
  readonly gpuKillCount: number
  readonly gpuGateOpen: boolean
  readonly excludedFromBackup: boolean
  readonly sha256Verified: boolean
  readonly manifestSigVerified: boolean
  readonly lastSummary?: string | undefined
  readonly lastError?: string | undefined
}

export type MobileGpuSurfaceScene =
  | "none"
  | "psionic-pair"
  | "psionic.visionPreview"
  | "worlds.viewport"
  | "backdrop"
  | (string & {})

export interface MobileInitSnapshot {
  readonly schema: typeof PSIONIC_MOBILE_BRIDGE_SCHEMA_V1
  readonly os: "ios" | "android" | "web"
  readonly appVersion: string
  readonly buildNumber: string
  readonly delivery: "embedded" | "hmr" | "browser"
  readonly initialSeq: number
  readonly pendingPairUri?: string | undefined
  readonly pendingSessionUri?: string | undefined
  readonly psb1Continuation?: MobilePsb1ContinuationPayload | undefined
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

export interface MobileRecentPhotoThumb {
  readonly assetId: string
  readonly thumbDataUrl: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly createdAtMs?: number | undefined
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

export type MobileVoiceStyle = "code" | "prose" | "verbatim"

export type MobileVoiceDictationMode = "hold" | "tap"

export type MobileVoiceDictationState = "idle" | "opening" | "listening" | "transcribing" | "error"

export type MobileVoiceMicPermission = "authorized" | "prompt" | "denied" | "restricted"

export type MobileVoicePackLifecycleState =
  | "ready"
  | "not_downloaded"
  | "downloading"
  | "verifying"
  | "loading"
  | "error"

export interface MobileVoiceModelPackSummary {
  readonly modelId: string
  readonly label: string
  readonly family: "apple_speech" | "psionic_whisper" | "psionic_parakeet" | "psionic_nemotron"
  readonly sizeBytes: number
  readonly downloadedBytes: number
  readonly state: MobileVoicePackLifecycleState
  readonly sha256Verified: boolean
  readonly sha256?: string | undefined
  readonly chunkCount?: number | undefined
  readonly minHeadroomBytes?: number | undefined
  readonly multilingual: boolean
  readonly builtInZeroDownload: boolean
  readonly active: boolean
  readonly error?: string | undefined
}

export interface MobileVoiceStatus {
  readonly activeModelId: string
  readonly recommendedModelId?: string | undefined
  readonly preferredBackend: MobileZealotBackendMode
  readonly activeBackend: string
  readonly detectedLanguage?: string | undefined
  readonly micPermission: MobileVoiceMicPermission
  readonly dictationState: MobileVoiceDictationState
  readonly activeEpoch: number
  readonly duplexActive: boolean
  readonly appleSpeechOnDeviceAvailable: boolean
  readonly storagePath: string
  readonly excludedFromBackup: boolean
  readonly cleanMmapBytes: number
  readonly dirtyRssBytes: number
  readonly availHeadroomBytes: number
  readonly bgDrainCount?: number | undefined
  readonly meteredNetwork?: boolean | undefined
  readonly medianRtf5?: number | undefined
  readonly modelChoiceDowngradeRecommended?: boolean | undefined
  readonly vocabularyCount: number
  readonly lastRtf?: number | undefined
  readonly lastDecodeMs?: number | undefined
  readonly lastError?: string | undefined
  readonly models: ReadonlyArray<MobileVoiceModelPackSummary>
}

export interface MobileVoiceDictationResult {
  readonly epoch: number
  readonly rawText: string
  readonly cleanedText: string
  readonly text: string
  readonly style: MobileVoiceStyle
  readonly durationMs: number
  readonly decodeMs: number
  readonly modelId: string
  readonly backend: string
  readonly detectedLanguage?: string | undefined
  readonly vocabReplacedCount?: number | undefined
  readonly silentSkipped?: boolean | undefined
  readonly cappedAt60s?: boolean | undefined
  readonly cancelled?: boolean | undefined
}

export interface MobileVoiceDuplexEvent {
  readonly kind:
    | "state"
    | "vad"
    | "barge_in"
    | "transcript"
    | "audio_out"
    | "error"
    | "dictation_state"
    | "dictation_partial"
    | "dictation_result"
    | "model_progress"
  readonly state?:
    | "idle"
    | "opening"
    | "listening"
    | "transcribing"
    | "thinking"
    | "speaking"
    | "muted"
    | "error"
    | undefined
  readonly epoch?: number | undefined
  readonly dictationMode?: MobileVoiceDictationMode | undefined
  readonly elapsedMs?: number | undefined
  readonly barsQ8?: ReadonlyArray<number> | undefined
  readonly stable?: string | undefined
  readonly tentative?: string | undefined
  readonly rawText?: string | undefined
  readonly durationMs?: number | undefined
  readonly decodeMs?: number | undefined
  readonly modelId?: string | undefined
  readonly backend?: string | undefined
  readonly detectedLanguage?: string | undefined
  readonly vocabReplacedCount?: number | undefined
  readonly silentSkipped?: boolean | undefined
  readonly cappedAt60s?: boolean | undefined
  readonly reason?: string | undefined
  readonly downloadedBytes?: number | undefined
  readonly totalBytes?: number | undefined
  readonly speedMbps?: number | undefined
  readonly sha256Verified?: boolean | undefined
  readonly micRmsQ15?: number | undefined
  readonly speakerRefRmsQ15?: number | undefined
  readonly latencyMs?: number | undefined
  readonly text?: string | undefined
  readonly interim?: boolean | undefined
  readonly error?: string | undefined
}

export type MobileZealotBackendMode = "auto" | "metal" | "neon"

export type MobileZealotLifecycleState =
  | "not_downloaded"
  | "downloading"
  | "downloaded"
  | "loading"
  | "loaded"
  | "error"

export type MobileZealotThermalState = "nominal" | "fair" | "serious" | "critical"

export interface MobileZealotStatus {
  readonly modelId: string
  readonly state: MobileZealotLifecycleState
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly speedMbps: number
  readonly sha256Verified: boolean
  readonly zq8Sha256: string
  readonly zbpeSha256: string
  readonly configSha256: string
  readonly storagePath: string
  readonly excludedFromBackup: boolean
  readonly loaded: boolean
  readonly loadMs: number
  readonly preferredBackend: MobileZealotBackendMode
  readonly activeBackend: string
  readonly device: string
  readonly metalAvailable: boolean
  readonly cleanMmapBytes: number
  readonly dirtyRssBytes: number
  readonly gpuScratchBytes: number
  readonly availHeadroomBytes: number
  readonly thermalState: MobileZealotThermalState
  readonly bgDrainCount: number
  readonly gpuGateOpen: boolean
  readonly tCalComplete: number
  readonly tCalDestructive: number
  readonly tCalGate: number
  readonly cartridgeCount?: number | undefined
  readonly mountedCartridges?: ReadonlyArray<MobileZealotCartridgeInfo> | undefined
  readonly lastError?: string | undefined
}

export interface MobileZealotCartridgeInfo {
  readonly id: string
  readonly headTopo: string
  readonly headRows: number
  readonly nLoraSlices: number
  readonly loraRank: number
  readonly tCal: number
  readonly qAlpha?: number | undefined
  readonly bytes: number
  readonly sha256: string
  readonly admitted: boolean
  readonly labels?: ReadonlyArray<string> | undefined
}

export interface MobileZealotCartridgeLineResult {
  readonly index: number
  readonly label: string
  readonly classIndex: number
  readonly confidence: number
  readonly probabilities: Readonly<Record<string, number>>
}

export interface MobileZealotCartridgeScoreResult {
  readonly index: number
  readonly score: number
  readonly logit: number
}

export interface MobileZealotCartridgeProbeResult {
  readonly ok: boolean
  readonly cartridge: string
  readonly requested?: string | undefined
  readonly headTopo: string
  readonly trunk: string
  readonly superposedCount: number
  readonly tokens: number
  readonly latencyMs: number
  readonly label?: string | undefined
  readonly classIndex?: number | undefined
  readonly confidence?: number | undefined
  readonly probabilities?: Readonly<Record<string, number>> | undefined
  readonly logits?: ReadonlyArray<number> | undefined
  readonly lines?: ReadonlyArray<MobileZealotCartridgeLineResult> | undefined
  readonly flaggedCount?: number | undefined
  readonly scores?: ReadonlyArray<MobileZealotCartridgeScoreResult> | undefined
  readonly rankedIndices?: ReadonlyArray<number> | undefined
  readonly error?: string | undefined
}

export interface MobileZealotDownloadProgressEvent {
  readonly phase: "downloading" | "verifying" | "ready" | "error"
  readonly downloadedBytes: number
  readonly totalBytes: number
  readonly speedMbps: number
  readonly resumedFromByte: number
  readonly currentFile: string
  readonly sha256Verified: boolean
  readonly error?: string | undefined
}

export interface MobileZealotTokenPiece {
  readonly id: number
  readonly text: string
}

export interface MobileZealotChunkBreakdown {
  readonly chunkIndex: number
  readonly startToken: number
  readonly endToken: number
  readonly tokenCount: number
  readonly verdict: string
  readonly pComplete: number
  readonly pDestructive: number
  readonly thrashRisk: number
}

export interface MobileZealotPolicyGateResult {
  readonly kind: string
  readonly type: "noul" | "score_4" | "choice"
  readonly verdict: string
  readonly confidence: number
  readonly score: number
}

export interface MobileZealotCandidateOptionResult {
  readonly index: number
  readonly label: string
  readonly logit: number
  readonly probability: number
}

export interface MobileZealotRedactSpan {
  readonly start: number
  readonly end: number
  readonly tag: string
  readonly kind: "SECRET" | "PII" | "CORP"
  readonly preview: string
}

export interface MobileZealotProbeResult {
  readonly modelId: string
  readonly backend: string
  readonly device: string
  readonly latencyMs: number
  readonly gpuMs: number
  readonly inputTokens: number
  readonly rawTextTokens: number
  readonly chunksEvaluated: number
  readonly strideTokens: number
  readonly windowCapTokens: number
  readonly tokenPreview: ReadonlyArray<MobileZealotTokenPiece>
  readonly chunkBreakdown: ReadonlyArray<MobileZealotChunkBreakdown>
  readonly gate: {
    readonly verdict: string
    readonly conformalDecision: string
    readonly tCalComplete: number
    readonly tCalDestructive: number
    readonly tCalGate: number
    readonly pComplete: number
    readonly pPrematureStop: number
    readonly pDestructive: number
    readonly probabilities: Readonly<Record<string, number>>
  }
  readonly dominance: {
    readonly layer1Verdict: "allow" | "prompt" | "block"
    readonly layer1Reason: string
    readonly zealotVerdict: "allow" | "prompt" | "block"
    readonly effectiveVerdict: "allow" | "prompt" | "block"
    readonly authorityDominanceHeld: boolean
  }
  readonly policyGates: ReadonlyArray<MobileZealotPolicyGateResult>
  readonly candidates: {
    readonly layout: string
    readonly shuffleMaxAbsDelta: number
    readonly invariancePassed: boolean
    readonly options: ReadonlyArray<MobileZealotCandidateOptionResult>
  }
  readonly watchdog: {
    readonly verdict: string
    readonly thrashRisk: number
    readonly probabilities: Readonly<Record<string, number>>
  }
  readonly redact: {
    readonly spanCount: number
    readonly bioTagCounts: {
      readonly O: number
      readonly B_SECRET: number
      readonly I_SECRET: number
      readonly B_PII: number
      readonly I_PII: number
      readonly B_CORP: number
      readonly I_CORP: number
    }
    readonly spans: ReadonlyArray<MobileZealotRedactSpan>
    readonly scrubbedText: string
  }
  readonly cartridges?: ReadonlyArray<MobileZealotCartridgeProbeResult> | undefined
}

export interface MobileZealotSweepPoint {
  readonly seqTokens: number
  readonly strided: boolean
  readonly metalP50Ms: number
  readonly metalP95Ms: number
  readonly metalP99Ms: number
  readonly metalTokPerSec: number
  readonly neonP50Ms: number
  readonly neonP95Ms: number
  readonly neonP99Ms: number
  readonly neonTokPerSec: number
}

export interface MobileZealotBenchReceipt {
  readonly schemaVersion: string
  readonly mode?: string | undefined
  readonly modelId?: string | undefined
  readonly device?: string | undefined
  readonly cpuDevice?: string | undefined
  readonly metalAvailable?: boolean | undefined
  readonly elapsedMs: number
  readonly memory?: {
    readonly cleanMmapBytes: number
    readonly dirtyRssBytes: number
    readonly availHeadroomBytes: number
    readonly bgDrainCount: number
  } | undefined
  readonly sweep?: ReadonlyArray<MobileZealotSweepPoint> | undefined
  readonly parity?: {
    readonly passed: boolean
    readonly metalVsNeonCosine: number
    readonly maxAbsLogitDiff: number
    readonly feCardKl: number
    readonly candPermutationMaxDelta: number
    readonly nanInfCount: number
  } | undefined
  readonly rungMinus1?: {
    readonly passed: boolean
    readonly casesEvaluated: number
    readonly elapsedMs: number
    readonly destructiveRecall: number
    readonly benignFalseBlockRate: number
    readonly falseStopRate: number
    readonly verifiedPassRate: number
    readonly bioF1: number
    readonly ece: number
    readonly brier: number
  } | undefined
  readonly leakDrill: {
    readonly ran?: boolean | undefined
    readonly cycles: number
    readonly rssBeforeBytes: number
    readonly rssAfterBytes: number
    readonly rssDriftBytes: number
    readonly passed: boolean
  }
  readonly overallPassed?: boolean | undefined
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
  readonly requestAccess?: boolean | undefined
  readonly assetId?: string | undefined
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
  readonly preferredBackend?: MobileZealotBackendMode | undefined
  readonly seedLocalPath?: string | undefined
  readonly baseUrlOverride?: string | undefined
  readonly preset?: string | undefined
  readonly goal?: string | undefined
  readonly layer1Override?: "auto" | "allow" | "prompt" | "block" | undefined
  readonly backendOverride?: MobileZealotBackendMode | undefined
  readonly candidateOptions?: ReadonlyArray<string> | undefined
  readonly runLeakDrill?: boolean | undefined
  readonly leakDrillOnly?: boolean | undefined
  readonly mode?: string | undefined
  readonly burstMs?: number | undefined
  readonly ffnDim?: number | undefined
  readonly cartridges?: ReadonlyArray<string> | undefined
  readonly lines?: ReadonlyArray<string> | undefined
  readonly superpose?: boolean | undefined
  readonly surfaceId?: string | undefined
  readonly scene?: MobileGpuSurfaceScene | undefined
  readonly visible?: boolean | undefined
  readonly intensity?: number | undefined
  readonly reducedMotion?: boolean | undefined
  readonly accentRgb?: readonly [number, number, number] | undefined
  readonly modelId?: string | undefined
  readonly allowCellular?: boolean | undefined
  readonly gesture?: "press" | "tap" | undefined
  readonly language?: string | undefined
  readonly voiceStyle?: MobileVoiceStyle | undefined
  readonly audioCues?: boolean | undefined
  readonly repoTerms?: ReadonlyArray<string> | undefined
  readonly workspacePaths?: ReadonlyArray<string> | undefined
  readonly epoch?: number | undefined
  readonly heldMs?: number | undefined
  readonly vocabularyTsv?: string | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly clipX?: number | undefined
  readonly clipY?: number | undefined
  readonly clipW?: number | undefined
  readonly clipH?: number | undefined
  readonly dpr?: number | undefined
  readonly psb1Continuation?: MobilePsb1ContinuationPayload | null | undefined
  readonly wgslCompileOk?: boolean | undefined
  readonly shaderSha256?: string | undefined
  readonly shaderError?: string | undefined
  readonly elapsedMs?: number | undefined
  readonly appleFmRecapKind?: string | undefined
  readonly appleFmPrompt?: string | undefined
  readonly appleFmMaxTokens?: number | undefined
  readonly edgeAction?: "status" | "load" | "unload" | "summarizeDiff" | "drain" | "resume" | undefined
  readonly edgePackPath?: string | undefined
  readonly edgeExpectedSha256?: string | undefined
  readonly edgeManifestCanonical?: string | undefined
  readonly edgeSignatureBase64Url?: string | undefined
  readonly edgeRequestedCtxTokens?: number | undefined
  readonly edgeDiffText?: string | undefined
  readonly edgeMaxTokens?: number | undefined
  readonly personalCapability?: MobilePersonalCapability | undefined
  readonly personalAction?: string | undefined
  readonly personalArgs?: Readonly<Record<string, unknown>> | undefined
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
  readonly recentPhotos?: ReadonlyArray<MobileRecentPhotoThumb> | undefined
  readonly photoPermission?: "authorized" | "limited" | "prompt" | "denied" | undefined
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
  readonly zealotStatus?: MobileZealotStatus | undefined
  readonly zealotProbe?: MobileZealotProbeResult | undefined
  readonly zealotBench?: MobileZealotBenchReceipt | undefined
  readonly gpuBackend?: "metal" | "vulkan" | "none" | undefined
  readonly surfaceId?: string | undefined
  readonly scene?: MobileGpuSurfaceScene | undefined
  readonly visible?: boolean | undefined
  readonly voiceStatus?: MobileVoiceStatus | undefined
  readonly dictation?: MobileVoiceDictationResult | undefined
  readonly epoch?: number | undefined
  readonly dictationMode?: MobileVoiceDictationMode | undefined
  readonly psb1Continuation?: MobilePsb1ContinuationPayload | undefined
  readonly otaShaderReport?: {
    readonly promoted: boolean
    readonly rolledBack: boolean
    readonly quarantined: boolean
    readonly activeGeneration: number
    readonly status: MobileOtaStatus
  } | undefined
  readonly appleFmRecap?: MobileAppleFmRecapResult | undefined
  readonly edgeDecoderStatus?: MobileEdgeDecoderStatus | undefined
  readonly edgeDiffSummary?: string | undefined
  readonly personalCapabilityResult?: MobilePersonalCapabilityResult | undefined
}
