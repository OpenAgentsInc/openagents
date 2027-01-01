/**
 * `@openagentsinc/app-contracts` — Pure TypeScript wire, domain, and platform contracts
 * shared by OpenAgents Mobile (Nitro UI) and OpenAgents Desktop (Electron).
 *
 * Zero React, zero DOM, zero Nitro/Electron native module imports.
 */

// ============================================================================
// Shared Domain Data Models
// ============================================================================

export interface ToolStep {
  readonly id: string;
  readonly kind: "read" | "search" | "edit" | "run";
  readonly title: string;
  readonly target: string;
  readonly duration: string;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly outputPreview?: string | undefined;
}

export interface DiffLine {
  readonly kind: "context" | "add" | "del" | "hunk";
  readonly oldLine?: number | undefined;
  readonly newLine?: number | undefined;
  readonly text: string;
}

export interface DiffFileModel {
  readonly path: string;
  readonly status: "M" | "A" | "D";
  readonly additions: number;
  readonly deletions: number;
  readonly lines: ReadonlyArray<DiffLine>;
}

export type RouteKind = "loopback" | "lan" | "tailscale" | "public";

export interface CandidateRoute {
  readonly kind: RouteKind;
  readonly url: string;
}

export interface PairedHostRecord {
  readonly serverId: string;
  readonly hostName: string;
  readonly version: string;
  readonly activeUrl: string;
  readonly activeKind: RouteKind;
  readonly sessionToken: string;
  readonly deviceId: string;
  readonly expiresAt: string;
  readonly candidateUrls: ReadonlyArray<CandidateRoute>;
}

// ============================================================================
// Platform Bridge Contracts
// ============================================================================

/**
 * Mirrors `Modules/OABridge/src/specs/OABridge.nitro.ts` so every shared host
 * module works identically across iOS, Android, macOS, Windows, and Linux.
 */
export interface PlatformBridge {
  deviceName(): string;
  getSecureItem(key: string): string | undefined;
  setSecureItem(key: string, value: string): void;
  deleteSecureItem(key: string): void;
  discoverLanHosts(timeoutMs: number): Promise<string>;
  resolveReverseDns(ip: string): Promise<string>;
  copyToClipboard(text: string): void;
  haptic(kind: string): void;
  openUrl(url: string): void;
  openInAppBrowser(url: string): void;
  setOnForeground(callback: (() => void) | undefined): void;
  setOnBackground(callback: (() => void) | undefined): void;
  pickImage(): Promise<string>;
  scanQrCode(): Promise<string>;
  readDocumentFileSync(relPath: string): string | undefined;
  writeDocumentFile(relPath: string, content: string): void;
}

/**
 * Mirrors `Modules/OAConnectors/src/specs/OAConnectors.nitro.ts` for OAuth and
 * bounded on-demand native OS connector queries without coupling to Nitro.
 */
export interface ConnectorsBridge {
  startOAuthSession(authorizeUrl: string, callbackScheme: string): Promise<string>;
  getPhoneConnectorPermission(kind: string): Promise<string>;
  requestPhoneConnectorPermission(kind: string): Promise<string>;
  queryPhoneConnectorOnDemand(kind: string, queryJson: string): Promise<string>;
}

export interface LocalServiceStatus {
  readonly id: "psionic-daemon" | "executor-local" | "desktop-acp-bridge";
  readonly label: string;
  readonly url: string;
  readonly reachable: boolean;
  readonly latencyMs: number | null;
  readonly detail?: string | undefined;
}

export interface DesktopRuntimeInfo {
  readonly platform: string;
  readonly arch: string;
  readonly electronVersion: string;
  readonly nodeVersion: string;
  readonly appVersion: string;
  readonly hostname: string;
  readonly safeStorageAvailable: boolean;
}

// ============================================================================
// ACP Agent, Model, Stream & Workspace Git Contracts
// ============================================================================

export type AgyEffortLevel = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AgyModelInfo {
  readonly id: string;
  readonly label: string;
}

export type AntigravityAccountAuthMode = "oauth" | "adc";

export interface AntigravityAccountProfile {
  /** `"antigravity"` (primary slot) or `"antigravity:<slug>"` (additional account). */
  readonly id: string;
  /** Short display label, e.g. `"OpenAgents"` or `"CD2028"`. */
  readonly label: string;
  readonly authMode: AntigravityAccountAuthMode;
  readonly gcpProject?: string | undefined;
  readonly gcpLocation?: string | undefined;
  readonly adcCredentialsPath?: string | undefined;
}

export interface AntigravityAccountProfileInput {
  /** Omit to create a new `"antigravity:<slug>"` profile; pass an existing ID to update. */
  readonly id?: string | undefined;
  readonly label: string;
  readonly authMode: AntigravityAccountAuthMode;
  readonly gcpProject?: string | null | undefined;
  readonly gcpLocation?: string | null | undefined;
  readonly adcCredentialsPath?: string | null | undefined;
}

export interface AcpAgentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly ready: boolean;
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly defaultModel: string | null;
  readonly models: readonly AgyModelInfo[];
  readonly supportsEffort: boolean;
  readonly statusDetail: string;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly transportKind?: "stdio" | "utility-process" | undefined;
  readonly preferredMode?: string | undefined;
  readonly diagnosticError?: string | null | undefined;
  readonly customBinaryPath?: string | null | undefined;
  readonly configuredEnvKeys?: readonly string[] | undefined;
  readonly accountEmail?: string | null | undefined;
  readonly accountPlan?: string | null | undefined;
  readonly antigravityProfile?: AntigravityAccountProfile | undefined;
}

export interface AcpHarnessConfigPatch {
  readonly agentId: string;
  /** Pass `null` or empty string to clear a custom binary path override. */
  readonly binaryPath?: string | null | undefined;
  /** Key-value env vars to add/update; pass `null` value to remove an existing key. */
  readonly env?: Readonly<Record<string, string | null>> | undefined;
}

export type AcpHarnessInstallStage =
  | "starting"
  | "downloading"
  | "verifying"
  | "extracting"
  | "installing"
  | "probing"
  | "done"
  | "error";

export interface AcpHarnessInstallProgress {
  readonly agentId: string;
  readonly stage: AcpHarnessInstallStage;
  readonly message: string;
  readonly percent?: number | undefined;
  readonly logLine?: string | undefined;
}

export interface AcpHarnessInstallResult {
  readonly ok: boolean;
  readonly agentId: string;
  readonly binaryPath?: string | null | undefined;
  readonly version?: string | null | undefined;
  readonly agents: readonly AcpAgentDescriptor[];
  readonly message: string;
  readonly error?: string | undefined;
  readonly logTail?: string | undefined;
}

export type PsionicLocalModelId =
  | "local/pq4a"
  | "local/mistral-5-nano"
  | "local/muse-glimmer-1.5";

export type PsionicLocalModelState =
  | "loaded"
  | "installed"
  | "partial"
  | "downloading"
  | "not-installed";

export interface PsionicModelDownloadSnapshot {
  readonly targetId: PsionicLocalModelId;
  readonly kind: "pack" | "lora-upgrade";
  readonly phase: "downloading" | "verifying" | "done" | "error";
  readonly itemLabel: string;
  readonly itemIndex: number;
  readonly itemTotal: number;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly bytesPerSec: number;
  readonly source?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export interface PsionicLocalModelCheckpoint {
  readonly installedLabel: string;
  readonly installedTag: string;
  readonly installedShaPrefix?: string | undefined;
  readonly supportNote: string;
  readonly latestReleaseId: string;
  readonly latestLabel: string;
  readonly latestTag: string;
  readonly latestShaPrefix: string;
  readonly upgradeAvailable: boolean;
  readonly upgradeBytes: number;
  readonly ignored: boolean;
}

export interface PsionicLocalModelDisk {
  readonly dirPath: string;
  readonly onDiskBytes: number;
  readonly expectedBytes: number;
  readonly partialBytes: number;
  readonly partFileCount: number;
  readonly shardSummary: string;
  readonly companionSummary?: string | undefined;
}

export interface PsionicLocalModelEntry {
  readonly id: PsionicLocalModelId;
  readonly packId: "pq4a" | "mistral-5-nano" | "muse-glimmer-1.5";
  readonly displayName: string;
  readonly shortName: string;
  readonly architectureSummary: string;
  readonly port: number;
  readonly provider: string;
  readonly state: PsionicLocalModelState;
  readonly isActiveInSession: boolean;
  readonly binaryReady: boolean;
  readonly checkpoint?: PsionicLocalModelCheckpoint | undefined;
  readonly disk: PsionicLocalModelDisk;
  readonly hardwareFit: {
    readonly compatible: boolean;
    readonly summary: string;
  };
  readonly activeDownload?: PsionicModelDownloadSnapshot | undefined;
}

export interface PsionicLocalModelsSnapshot {
  readonly hardwareSummary: string;
  readonly freeDiskBytes: number;
  readonly models: readonly PsionicLocalModelEntry[];
}

export interface PsionicLocalModelActionResult {
  readonly ok: boolean;
  readonly modelId: string;
  readonly message: string;
  readonly error?: string | undefined;
  readonly snapshot?: PsionicLocalModelsSnapshot | undefined;
  readonly agents?: readonly AcpAgentDescriptor[] | undefined;
}

export interface AgyStatus {
  readonly installed: boolean;
  readonly binaryPath: string | null;
  readonly version: string | null;
  readonly defaultCwd: string;
  readonly models: readonly AgyModelInfo[];
  readonly error?: string | undefined;
}

export interface AgyPromptAttachment {
  readonly id: string;
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly path?: string | undefined;
  readonly dataUrl?: string | undefined;
}

export interface AgyTurnRequest {
  readonly runId: string;
  readonly threadId: string;
  readonly agentId?: string | undefined;
  readonly prompt: string;
  readonly conversationId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: AgyEffortLevel | undefined;
  readonly attachments?: readonly AgyPromptAttachment[] | undefined;
}

export interface AgyQuestionOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface AgyQuestionItem {
  readonly id: string;
  readonly prompt: string;
  readonly options: readonly AgyQuestionOption[];
  readonly multiSelect?: boolean | undefined;
  readonly allowOther?: boolean | undefined;
}

export interface AgyQuestionRequest {
  readonly requestId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly title?: string | undefined;
  readonly questions: readonly AgyQuestionItem[];
}

export interface AgyQuestionAnswer {
  readonly requestId: string;
  readonly answers: Readonly<Record<string, readonly string[]>>;
  readonly otherText?: Readonly<Record<string, string>> | undefined;
  readonly cancelled?: boolean | undefined;
}

export type AgyToolCallKind =
  | "read"
  | "edit"
  | "execute"
  | "search"
  | "fetch"
  | "delete"
  | "move"
  | "other";

export type AgyToolCallStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled";

export type AgyPlanStepStatus = "pending" | "in_progress" | "completed" | "skipped" | "failed";

export interface AgyPlanStep {
  readonly title: string;
  readonly status: AgyPlanStepStatus;
  readonly priority?: string | undefined;
}

export interface AgyToolCallInfo {
  readonly id: string;
  readonly name: string;
  readonly kind: AgyToolCallKind;
  readonly title: string;
  readonly status: AgyToolCallStatus;
  readonly target?: string | undefined;
  readonly command?: string | undefined;
  readonly inputPreview?: string | undefined;
  readonly outputPreview?: string | undefined;
  readonly exitCode?: number | undefined;
}

export type AgyStreamEvent =
  | {
      readonly type: "init";
      readonly runId: string;
      readonly threadId: string;
      readonly conversationId: string;
      readonly cwd?: string | undefined;
      readonly permissionMode?: string | undefined;
    }
  | {
      readonly type: "delta";
      readonly runId: string;
      readonly threadId: string;
      readonly text: string;
    }
  | {
      readonly type: "thought";
      readonly runId: string;
      readonly threadId: string;
      readonly text: string;
    }
  | {
      readonly type: "tool_call";
      readonly runId: string;
      readonly threadId: string;
      readonly toolCall: AgyToolCallInfo;
    }
  | {
      readonly type: "plan";
      readonly runId: string;
      readonly threadId: string;
      readonly steps: readonly AgyPlanStep[];
    }
  | {
      readonly type: "question";
      readonly runId: string;
      readonly threadId: string;
      readonly question: AgyQuestionRequest;
    }
  | {
      readonly type: "question_resolved";
      readonly runId: string;
      readonly threadId: string;
      readonly requestId: string;
    }
  | {
      readonly type: "title";
      readonly runId: string;
      readonly threadId: string;
      readonly title: string;
    }
  | {
      readonly type: "activity";
      readonly runId: string;
      readonly threadId: string;
      readonly stepType: string;
      readonly state: string;
      readonly label: string;
    }
  | {
      readonly type: "result";
      readonly runId: string;
      readonly threadId: string;
      readonly conversationId?: string | undefined;
      readonly status: string;
      readonly response?: string | undefined;
      readonly durationSeconds?: number | undefined;
    }
  | {
      readonly type: "error";
      readonly runId: string;
      readonly threadId: string;
      readonly message: string;
    }
  | {
      readonly type: "done";
      readonly runId: string;
      readonly threadId: string;
      readonly exitCode: number | null;
      readonly cancelled?: boolean | undefined;
    };

export interface ActiveAcpRunSnapshot {
  readonly runId: string;
  readonly threadId: string;
  readonly conversationId?: string | undefined;
  readonly agentId: string;
  readonly startedAt: number;
  readonly bufferedEvents: readonly AgyStreamEvent[];
}

export type WorkspaceEnvMode = "local" | "worktree" | "cloud";

export interface WorkspaceGitInfo {
  readonly cwd: string;
  readonly isGitRepo: boolean;
  readonly repoRoot: string | null;
  readonly branch: string | null;
  readonly branches: readonly string[];
  readonly dirtyCount: number;
  readonly isWorktree: boolean;
  readonly remoteUrl?: string | null | undefined;
}

export interface CreateWorktreeResult {
  readonly ok: boolean;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly error?: string | undefined;
}

export interface GitChangedFile {
  readonly path: string;
  readonly status: "M" | "A" | "D" | "R" | "?";
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly additions: number;
  readonly deletions: number;
}

export interface GitDiffSnapshot {
  readonly cwd: string;
  readonly isGitRepo: boolean;
  readonly branch: string | null;
  readonly files: readonly GitChangedFile[];
  readonly diffsByPath: Readonly<Record<string, string>>;
  readonly error?: string | undefined;
}

export interface GitWorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  readonly isMain: boolean;
}

export interface PairedDeviceSummary {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly expiresAtMs: number;
}

export interface DesktopUpdateStatus {
  readonly state: "idle" | "checking" | "available" | "up_to_date" | "unsupported" | "error";
  readonly currentVersion: string;
  readonly latestVersion?: string | undefined;
  readonly detail?: string | undefined;
}

export interface DesktopAuthSession {
  readonly accountId: string;
  readonly email: string;
  readonly displayName: string;
  readonly origin: string;
  readonly signedInAt: string;
  readonly usdCreditsMicros?: number | undefined;
}

export interface DesktopAuthResult {
  readonly ok: boolean;
  readonly session?: DesktopAuthSession | undefined;
  readonly cancelled?: boolean | undefined;
  readonly error?: string | undefined;
}

export type DesktopMenuCommand =
  | "new-chat"
  | "close-active"
  | "open-settings"
  | "toggle-sidebar"
  | "toggle-changes"
  | "find-in-thread"
  | "open-search"
  | "add-project"
  | "import-antigravity"
  | "check-updates";

// ============================================================================
// Local HTTP/SSE Bridge & Ed25519 Host-Proof Pairing Contracts
// ============================================================================

export interface LocalBridgeCandidateRoute {
  readonly kind: RouteKind;
  readonly url: string;
}

export interface RemoteTunnelState {
  readonly enabled: boolean;
  readonly status: "disabled" | "provisioning" | "connected" | "error";
  readonly stage?: string | undefined;
  readonly publicUrl: string | null;
  readonly routeLabel: string | null;
  readonly error?: string | undefined;
}

export interface LocalBridgeInfo {
  readonly running: boolean;
  readonly serverId: string;
  readonly hostName: string;
  readonly version: string;
  readonly loopbackUrl: string;
  readonly lanUrl: string | null;
  readonly tailscaleUrl: string | null;
  readonly tunnelUrl: string | null;
  readonly remoteTunnel: RemoteTunnelState;
  readonly port: number;
  readonly loopbackToken: string;
  readonly hostPublicKey: string;
  readonly fingerprint: string;
  readonly pairingCode: string;
  readonly pairingCodeExpiresAt: string;
  readonly pairingUri: string;
  readonly candidateUrls: readonly LocalBridgeCandidateRoute[];
  readonly pairedDeviceCount: number;
}

export interface BridgeHealthPayload {
  readonly id: string;
  readonly hostName: string;
  readonly version: string;
  readonly pid: number;
  readonly uptimeMs: number;
  readonly activeSessions: number;
  readonly totalSessions: number;
  readonly hostPublicKey: string;
  readonly fingerprint: string;
  readonly capabilities: readonly string[];
}

export interface AntigravityConversationSummary {
  readonly conversationId: string;
  readonly title: string;
  readonly cwd: string;
  readonly updatedAt: number;
  readonly stepCount: number;
  readonly hasTranscript: boolean;
}

export interface ImportedAntigravityMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly thought?: string | undefined;
  readonly toolCalls?: readonly AgyToolCallInfo[] | undefined;
  readonly planSteps?: readonly AgyPlanStep[] | undefined;
  readonly modelLabel?: string | undefined;
}

export interface ImportedAntigravityConversation {
  readonly ok: boolean;
  readonly conversationId: string;
  readonly title: string;
  readonly cwd: string;
  readonly updatedAt: number;
  readonly model?: string | undefined;
  readonly effort?: AgyEffortLevel | undefined;
  readonly messages: readonly ImportedAntigravityMessage[];
  readonly error?: string | undefined;
}

export interface ContextMenuItemDescriptor {
  readonly id?: string | undefined;
  readonly label?: string | undefined;
  readonly type?: "normal" | "separator" | undefined;
  readonly enabled?: boolean | undefined;
  readonly destructive?: boolean | undefined;
}

export interface WorkspaceFileReadResult {
  readonly ok: boolean;
  readonly resolvedPath: string;
  readonly content?: string | undefined;
  readonly mtimeMs?: number | undefined;
  readonly sizeBytes?: number | undefined;
  readonly lineCount?: number | undefined;
  readonly isBinary?: boolean | undefined;
  readonly tooLarge?: boolean | undefined;
  readonly isDirectory?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface WorkspaceFileWriteResult {
  readonly ok: boolean;
  readonly resolvedPath: string;
  readonly mtimeMs?: number | undefined;
  readonly sizeBytes?: number | undefined;
  readonly conflict?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface WorkspaceDirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly isDirectory: boolean;
}

export interface WorkspaceDirectoryListResult {
  readonly ok: boolean;
  readonly resolvedPath: string;
  readonly entries: readonly WorkspaceDirectoryEntry[];
  readonly truncated?: boolean | undefined;
  readonly error?: string | undefined;
}

export interface AutopilotChannelSetting {
  readonly id: string;
  readonly title: string;
  readonly schedule: string;
  readonly description: string;
  readonly instructions: string;
}

export type AutopilotPresenceState =
  | "at-desk"
  | "in-call"
  | "screen-sharing"
  | "quiet-hours"
  | "away";

export interface AutopilotPresenceStatus {
  readonly state: AutopilotPresenceState;
  readonly allowProactiveNotification: boolean;
  readonly suppressVisualPreview: boolean;
  readonly pendingNotificationCount: number;
  readonly reason?: string | undefined;
  readonly checkedAt: string;
}

export type AutopilotAuditAction =
  | "routine.run"
  | "routine.skipped_gate"
  | "routine.failed"
  | "morning_brief.dispatched"
  | "memory.upsert"
  | "memory.delete"
  | "persona.upsert"
  | "persona.delete"
  | "secret.saved"
  | "config.updated"
  | "storage.recovered";

export type AutopilotAuditStatus = "ok" | "skipped" | "error";

export interface AutopilotAuditEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly action: AutopilotAuditAction;
  readonly summary: string;
  readonly targetId?: string | undefined;
  readonly status: AutopilotAuditStatus;
}

export interface AutopilotConfig {
  readonly briefEnabled: boolean;
  readonly briefTime: string;
  readonly instructionsByChannel: Record<string, string>;
  readonly lastBriefDate?: string | undefined;
  readonly quietHoursEnabled?: boolean | undefined;
  readonly quietHoursStart?: string | undefined;
  readonly quietHoursEnd?: string | undefined;
  readonly maskNotificationsDuringScreenShare?: boolean | undefined;
}

export type DesktopDevMainReloadPhase =
  | "idle"
  | "pulling"
  | "installing"
  | "building"
  | "relaunching"
  | "error";

export interface DesktopDevMainStatus {
  readonly enabled: boolean;
  readonly stale: boolean;
  readonly branch?: string | undefined;
  readonly bootCommit?: string | undefined;
  readonly latestCommit?: string | undefined;
  readonly latestSubject?: string | undefined;
  readonly aheadCount: number;
  readonly needsPull: boolean;
  readonly phase: DesktopDevMainReloadPhase;
  readonly error?: string | undefined;
  readonly checkedAt?: number | undefined;
}

export interface DesktopDevMainReloadResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

export interface DesktopBridgeApi {
  readonly bridge: PlatformBridge;
  getSecureItem?(key: string): string | undefined;
  setSecureItem?(key: string, value: string): boolean;
  deleteSecureItem?(key: string): boolean;
  getRuntimeInfo(): Promise<DesktopRuntimeInfo>;
  probeLocalServices(): Promise<readonly LocalServiceStatus[]>;
  getLocalBridgeInfo(): Promise<LocalBridgeInfo>;
  rotateBridgePairingCode(): Promise<LocalBridgeInfo>;
  setRemoteTunnelEnabled(enabled: boolean): Promise<LocalBridgeInfo>;
  showContextMenu(
    items: readonly ContextMenuItemDescriptor[],
    position?: { readonly x: number; readonly y: number },
  ): Promise<string | null>;
  revealPathInFileManager(targetPath: string): Promise<boolean>;
  openPathInTerminal(targetPath: string): Promise<boolean>;
  resolveConversationPath(threadId: string, conversationId?: string): Promise<string | null>;
  readWorkspaceFile(targetPath: string, baseCwd?: string): Promise<WorkspaceFileReadResult>;
  listWorkspaceDirectory(dirPath: string): Promise<WorkspaceDirectoryListResult>;
  writeWorkspaceFile(
    targetPath: string,
    content: string,
    options?: { readonly expectedMtimeMs?: number | undefined; readonly force?: boolean | undefined },
  ): Promise<WorkspaceFileWriteResult>;
  minimizeWindow(): void;
  maximizeWindow(): void;
  closeWindow(): void;
  getAgyStatus(): Promise<AgyStatus>;
  listAcpAgents(forceRefresh?: boolean): Promise<readonly AcpAgentDescriptor[]>;
  saveAcpHarnessConfig?(patch: AcpHarnessConfigPatch): Promise<readonly AcpAgentDescriptor[]>;
  saveAntigravityProfile?(
    profile: AntigravityAccountProfileInput,
  ): Promise<readonly AcpAgentDescriptor[]>;
  deleteAntigravityProfile?(profileId: string): Promise<readonly AcpAgentDescriptor[]>;
  installAcpHarness?(agentId: string): Promise<AcpHarnessInstallResult>;
  onAcpHarnessInstallProgress?(
    listener: (progress: AcpHarnessInstallProgress) => void,
  ): () => void;
  listPsionicLocalModels?(): Promise<PsionicLocalModelsSnapshot>;
  downloadPsionicModel?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  pausePsionicModelDownload?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  loadPsionicModel?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  unloadPsionicModel?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  upgradePsionicModel?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  redownloadPsionicModel?(
    modelId: PsionicLocalModelId,
    options?: { readonly cleanAll?: boolean | undefined },
  ): Promise<PsionicLocalModelActionResult>;
  deletePsionicModel?(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult>;
  onPsionicModelDownloadProgress?(
    listener: (progress: PsionicModelDownloadSnapshot) => void,
  ): () => void;
  listActiveAcpRuns(): Promise<readonly ActiveAcpRunSnapshot[]>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  pickAttachments(defaultPath?: string): Promise<readonly AgyPromptAttachment[]>;
  inspectWorkspace(cwd: string): Promise<WorkspaceGitInfo>;
  switchGitBranch(
    cwd: string,
    branch: string,
    create?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  createGitWorktree(cwd: string, baseBranch?: string): Promise<CreateWorktreeResult>;
  startAgyTurn(
    req: AgyTurnRequest,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  cancelAgyTurn(runId: string): Promise<boolean>;
  onAgyEvent(listener: (event: AgyStreamEvent) => void): () => void;
  listAntigravityConversations(options?: {
    readonly query?: string | undefined;
    readonly limit?: number | undefined;
  }): Promise<readonly AntigravityConversationSummary[]>;
  importAntigravityConversation(conversationId: string): Promise<ImportedAntigravityConversation>;
  respondToAcpQuestion(
    answer: AgyQuestionAnswer,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  listWorkspaceFiles(cwd: string, query?: string, limit?: number): Promise<readonly string[]>;
  getGitDiffSnapshot(cwd: string): Promise<GitDiffSnapshot>;
  stageGitFile(
    cwd: string,
    filePath: string,
    unstage?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  discardGitFile(
    cwd: string,
    filePath: string,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  commitGitChanges(
    cwd: string,
    message: string,
    stageAll?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  pushGitBranch(cwd: string): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  listGitWorktrees(cwd: string): Promise<readonly GitWorktreeEntry[]>;
  removeGitWorktree(
    cwd: string,
    worktreePath: string,
    force?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  listPairedDevices(): Promise<readonly PairedDeviceSummary[]>;
  revokePairedDevice(deviceId: string): Promise<boolean>;
  notifyTurnCompleted(payload: {
    readonly title: string;
    readonly body: string;
    readonly threadId?: string | undefined;
  }): void;
  checkForUpdates(): Promise<DesktopUpdateStatus>;
  getDevMainStatus(): Promise<DesktopDevMainStatus>;
  reloadFromMain(): Promise<DesktopDevMainReloadResult>;
  onDevMainStatus(listener: (status: DesktopDevMainStatus) => void): () => void;
  openNewWindow(): void;
  onMenuCommand(listener: (command: DesktopMenuCommand) => void): () => void;
  loadSqliteWorkspaceState(): Promise<{
    readonly threadsJson: string | null;
    readonly projectsJson: string | null;
  }>;
  saveSqliteWorkspaceState(threadsJson: string, projectsJson: string): Promise<boolean>;
  getAuthSession(): Promise<DesktopAuthSession | null>;
  startBrowserSignIn(): Promise<DesktopAuthResult>;
  cancelBrowserSignIn(): Promise<boolean>;
  signOut(): Promise<boolean>;
  getCloudAgentConfig(): Promise<CloudAgentConfig>;
  setCloudAgentConfig(config: CloudAgentConfig): Promise<CloudAgentConfig>;
  liftAgyAuthToCloud(
    override?: Partial<CloudAgentConfig>,
  ): Promise<CloudAgentAuthStatus & { readonly ok: boolean; readonly error?: string | undefined }>;
  getAutopilotConfig(): Promise<AutopilotConfig>;
  setAutopilotConfig(patch: Partial<AutopilotConfig>): Promise<AutopilotConfig>;
  getAutopilotPresence?(): Promise<AutopilotPresenceStatus>;
  getAutopilotAuditLog?: ((limit?: number) => Promise<AutopilotAuditEntry[]>) | undefined;
  triggerAutopilotBrief(): Promise<boolean>;
  onAutopilotBriefTrigger(listener: (payload: { readonly prompt: string }) => void): () => void;
  listRoutines(): Promise<readonly RoutineRecord[]>;
  upsertRoutine(routine: RoutineRecord): Promise<RoutineRecord | null>;
  deleteRoutine(id: string): Promise<boolean>;
  listRoutineRuns(routineId: string, limit?: number): Promise<readonly RoutineRunRecord[]>;
  runRoutineNow(
    id: string,
    options?: { readonly bypassGate?: boolean | undefined },
  ): Promise<RoutineRunRecord | null>;
  onRoutineRunRecorded(
    listener: (payload: {
      readonly run: RoutineRunRecord;
      readonly routine: RoutineRecord;
    }) => void,
  ): () => void;
  listMemory(options?: {
    readonly includeDeleted?: boolean | undefined;
    readonly since?: number | undefined;
  }): Promise<readonly MemoryRecord[]>;
  upsertMemory(item: MemoryRecord): Promise<MemoryRecord | null>;
  deleteMemory(id: string): Promise<boolean>;
  listPersonas(options?: {
    readonly includeDeleted?: boolean | undefined;
    readonly since?: number | undefined;
  }): Promise<readonly AgentPersonaRecord[]>;
  upsertPersona(persona: AgentPersonaRecord): Promise<AgentPersonaRecord | null>;
  deletePersona(id: string): Promise<boolean>;
}

// ============================================================================
// Synced Cloud Agent Contracts
// ============================================================================

export const DEFAULT_CLOUD_AGENT_URL = "https://openagents-cloud-agent.vercel.app" as const;

export type CloudAgentStatus = "creating" | "ready" | "running" | "stopped" | "error";

export interface CloudAgentConfig {
  readonly url: string;
  readonly token: string;
}

export interface CloudAgentAuthStatus {
  readonly configured: boolean;
  readonly email: string | null;
  readonly projectId: string | null;
  readonly region: string | null;
  readonly authMethod: string | null;
  readonly sourceHost: string | null;
  readonly githubConfigured?: boolean | undefined;
  readonly githubUser?: string | null | undefined;
  readonly updatedAt: string | null;
}

export interface CloudAgentMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly createdAt: string;
  readonly streaming?: boolean | undefined;
  readonly model?: string | undefined;
  readonly startedAt?: number | undefined;
  readonly durationSeconds?: number | undefined;
  readonly thought?: string | undefined;
  readonly focus?: string | undefined;
  readonly activity?: string | undefined;
  readonly toolCalls?: ReadonlyArray<AgyToolCallInfo> | undefined;
  readonly planSteps?: ReadonlyArray<AgyPlanStep> | undefined;
  readonly error?: boolean | undefined;
}

export type CloudAgentEventKind =
  | "status"
  | "init"
  | "thought"
  | "delta"
  | "activity"
  | "tool"
  | "result"
  | "git_status"
  | "error"
  | "turn_done"
  | "user_message";

export interface CloudAgentEvent {
  readonly seq: number;
  readonly kind: CloudAgentEventKind;
  readonly timestamp: string;
  readonly text?: string | undefined;
  readonly label?: string | undefined;
  readonly toolName?: string | undefined;
  readonly state?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly messageId?: string | undefined;
  readonly status?: CloudAgentStatus | undefined;
}

export interface CloudAgentGitSummary {
  readonly branch: string | null;
  readonly statusShort: string;
  readonly changedFiles: number;
  readonly diffPreview: string;
  readonly updatedAt: string;
}

export interface CloudAgentSummary {
  readonly id: string;
  readonly name: string;
  readonly status: CloudAgentStatus;
  readonly sandboxName: string;
  readonly repoUrl: string | null;
  readonly model: string;
  readonly agyConversationId: string | null;
  readonly activeActivity: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messageCount: number;
  readonly lastMessagePreview: string;
  readonly lastEventSeq: number;
  readonly changedFiles: number;
}

export interface CloudAgentDetail {
  readonly id: string;
  readonly name: string;
  readonly status: CloudAgentStatus;
  readonly sandboxName: string;
  readonly repoUrl: string | null;
  readonly model: string;
  readonly agyConversationId: string | null;
  readonly activeActivity: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<CloudAgentMessage>;
  readonly lastEventSeq: number;
  readonly gitSummary: CloudAgentGitSummary | null;
}

export interface CreateCloudAgentRequest {
  readonly name?: string | undefined;
  readonly prompt: string;
  readonly repoUrl?: string | undefined;
  readonly model?: string | undefined;
}

export interface SteerCloudAgentRequest {
  readonly prompt: string;
  readonly interrupt?: boolean | undefined;
  readonly model?: string | undefined;
}

export interface CloudAgentEventsResponse {
  readonly events: ReadonlyArray<CloudAgentEvent>;
  readonly lastSeq: number;
  readonly status: CloudAgentStatus;
  readonly activeActivity: string | null;
  readonly agent: CloudAgentDetail;
}

export interface CloudAgentDiffResponse {
  readonly gitSummary: CloudAgentGitSummary | null;
  readonly fullDiff: string;
}

// ============================================================================
// Long-Lived Assistants & Local/Cloud Routine Contracts
// ============================================================================

export type RoutineExecutionTarget =
  | { readonly kind: "cloud-eve" }
  | {
      readonly kind: "paired-desktop";
      readonly hostId?: string | undefined;
      readonly harness?: "psionic-code" | "antigravity" | "opencode" | "droid" | "maple" | undefined;
      readonly cwd?: string | undefined;
    }
  | { readonly kind: "auto-hybrid"; readonly preferredHostId?: string | undefined };

export type RoutineApprovalPolicy = "auto" | "always" | "once";

export type RoutineRunStatus = "skipped-gate" | "succeeded" | "awaiting-approval" | "failed";

export interface RoutineRecord {
  readonly id: string;
  readonly title: string;
  readonly personaId?: string | undefined;
  readonly target: RoutineExecutionTarget;
  readonly cronExpression: string;
  readonly timezone: string;
  readonly prompt: string;
  readonly gateCommand?: string | undefined;
  readonly enabled: boolean;
  readonly approvalPolicy: RoutineApprovalPolicy;
  readonly nextRunAt?: number | undefined;
  readonly lastRunAt?: number | undefined;
  readonly lastRunStatus?: RoutineRunStatus | undefined;
  readonly updatedAt: number;
  readonly deletedAt?: number | undefined;
}

export interface RoutineRunRecord {
  readonly id: string;
  readonly routineId: string;
  readonly startedAt: number;
  readonly finishedAt?: number | undefined;
  readonly status: RoutineRunStatus;
  readonly gateOutput?: string | undefined;
  readonly threadId?: string | undefined;
  readonly summary?: string | undefined;
  readonly tokenCostUsd?: number | undefined;
}

export type MemoryCategory = "preference" | "project" | "work" | "fact";

export type MemoryScope = "global" | `agent:${string}` | `project:${string}`;

export interface MemoryRecord {
  readonly id: string;
  readonly text: string;
  readonly category: MemoryCategory;
  readonly scope: MemoryScope;
  readonly source?: string | undefined;
  readonly updatedAt: number;
  readonly deletedAt?: number | undefined;
}

export interface AgentPersonaRecord {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly instructions: string;
  readonly icon: string;
  readonly accentColor: string;
  readonly defaultTarget?: RoutineExecutionTarget | undefined;
  readonly allowedConnectors: readonly string[];
  readonly skillIds: readonly string[];
  readonly pinned: boolean;
  readonly updatedAt: number;
  readonly deletedAt?: number | undefined;
}

// ============================================================================
// Runtime Registries (PlatformBridge + Fetch — Zero Nitro Imports)
// ============================================================================

const GLOBAL_BRIDGE_KEY = "__OPENAGENTS_PLATFORM_BRIDGE__";
const GLOBAL_FETCH_KEY = "__OPENAGENTS_PLATFORM_FETCH__";

let registeredBridge: PlatformBridge | null = null;
let registeredFetch: typeof globalThis.fetch | null = null;

/**
 * Registers the active platform's `PlatformBridge` (Nitro `OABridge` on mobile,
 * Electron `window.openAgentsDesktop.bridge` on desktop, or a mock in tests).
 */
export function registerPlatformBridge(bridge: PlatformBridge | null): void {
  registeredBridge = bridge;
  try {
    (globalThis as Record<string, unknown>)[GLOBAL_BRIDGE_KEY] = bridge;
  } catch {
    // Ignore frozen globalThis environments.
  }
}

/**
 * Returns the registered `PlatformBridge`, checking `globalThis`, Electron
 * `window.openAgentsDesktop.bridge`, and the Nitro hybrid proxy before returning `null`.
 */
export function getPlatformBridge(): PlatformBridge | null {
  if (registeredBridge !== null) {
    return registeredBridge;
  }
  const g = globalThis as Record<string, unknown>;
  const fromGlobal = g[GLOBAL_BRIDGE_KEY] as PlatformBridge | null | undefined;
  if (fromGlobal && typeof fromGlobal.getSecureItem === "function") {
    return fromGlobal;
  }
  const electronDesktop = (g.window as { openAgentsDesktop?: DesktopBridgeApi } | undefined)
    ?.openAgentsDesktop;
  if (electronDesktop?.bridge && typeof electronDesktop.bridge.getSecureItem === "function") {
    return electronDesktop.bridge;
  }
  try {
    const nitroProxy = g.NitroModulesProxy as
      | { getHybridClass?: (name: string) => unknown }
      | undefined;
    const hybrid = nitroProxy?.getHybridClass?.("oabridge.OABridge") as
      | Partial<PlatformBridge>
      | undefined;
    if (hybrid && typeof hybrid.getSecureItem === "function") {
      return hybrid as PlatformBridge;
    }
  } catch {
    // Nitro runtime not present (Node/Electron/browser).
  }
  return null;
}

/**
 * Registers the active platform's un-clobbered `fetch` (Nitro native fetch on mobile,
 * Chromium fetch on Electron, or custom test fetch).
 */
export function registerPlatformFetch(fetchImpl: typeof globalThis.fetch | null): void {
  registeredFetch = fetchImpl;
  try {
    (globalThis as Record<string, unknown>)[GLOBAL_FETCH_KEY] = fetchImpl;
  } catch {
    // Ignore frozen globalThis environments.
  }
}

/**
 * Resolves the active `fetch` implementation cleanly with zero `nitro-ui-runtime` coupling.
 */
export function resolveRuntimeFetch(
  override?: typeof globalThis.fetch,
): typeof globalThis.fetch {
  if (override) return override;
  if (registeredFetch) return registeredFetch;
  const fromGlobal = (globalThis as Record<string, unknown>)[GLOBAL_FETCH_KEY] as
    | typeof globalThis.fetch
    | null
    | undefined;
  if (fromGlobal) return fromGlobal;
  return globalThis.fetch;
}

/**
 * Creates a deterministic in-memory `PlatformBridge` for unit tests or browser preview.
 */
export function createMemoryPlatformBridge(deviceName = "OpenAgents Preview"): PlatformBridge {
  const kv = new Map<string, string>();
  const docs = new Map<string, string>();
  return {
    deviceName: () => deviceName,
    getSecureItem: (key) => kv.get(key),
    setSecureItem: (key, value) => {
      kv.set(key, value);
    },
    deleteSecureItem: (key) => {
      kv.delete(key);
    },
    discoverLanHosts: async () => "[]",
    resolveReverseDns: async () => "",
    copyToClipboard: () => {},
    haptic: () => {},
    openUrl: () => {},
    openInAppBrowser: () => {},
    setOnForeground: () => {},
    setOnBackground: () => {},
    pickImage: async () => "",
    scanQrCode: async () => "",
    readDocumentFileSync: (relPath) => docs.get(relPath),
    writeDocumentFile: (relPath, content) => {
      docs.set(relPath, content);
    },
  };
}
