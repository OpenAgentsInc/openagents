import type {
  AcpAgentDescriptor,
  AcpHarnessConfigPatch,
  AcpHarnessInstallProgress,
  AcpHarnessInstallResult,
  ActiveAcpRunSnapshot,
  AgentPersonaRecord,
  AgyPromptAttachment,
  AgyQuestionAnswer,
  AgyStatus,
  AgyStreamEvent,
  AgyTurnRequest,
  AntigravityAccountProfileInput,
  AntigravityConversationSummary,
  AutopilotAuditEntry,
  AutopilotConfig,
  AutopilotPresenceStatus,
  CloudAgentAuthStatus,
  CloudAgentConfig,
  ContextMenuItemDescriptor,
  CreateWorktreeResult,
  DesktopAuthResult,
  DesktopAuthSession,
  DesktopBridgeApi,
  DesktopDevMainReloadResult,
  DesktopDevMainStatus,
  DesktopMenuCommand,
  DesktopRuntimeInfo,
  DesktopUpdateStatus,
  GitDiffSnapshot,
  GitWorktreeEntry,
  ImportedAntigravityConversation,
  LocalBridgeInfo,
  LocalServiceStatus,
  MemoryRecord,
  PairedDeviceSummary,
  PlatformBridge,
  PsionicLocalModelActionResult,
  PsionicLocalModelId,
  PsionicLocalModelsSnapshot,
  PsionicModelDownloadSnapshot,
  RoutineRecord,
  RoutineRunRecord,
  WorkspaceDirectoryListResult,
  WorkspaceFileReadResult,
  WorkspaceFileWriteResult,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import { contextBridge, ipcRenderer } from "electron";
import {
  DEFAULT_DESKTOP_BOOT_STATE,
  DESKTOP_CHROME_IPC_CHANNELS,
  parseDesktopBootStateArgv,
  type DesktopBootState,
  type DesktopNativeThemeSnapshot,
  type DesktopWindowChromeApi,
  type TitlebarDoubleClickResult,
  type TrafficLightPositionUpdateInput,
  type TrafficLightPositionUpdateResult,
} from "../main/windowChromeMath.ts";

const bootState: Readonly<DesktopBootState> = Object.freeze(
  parseDesktopBootStateArgv(
    typeof process !== "undefined" && Array.isArray(process.argv) ? process.argv : [],
  ) ?? { ...DEFAULT_DESKTOP_BOOT_STATE },
);

let onForegroundCallback: (() => void) | undefined;
let onBackgroundCallback: (() => void) | undefined;

ipcRenderer.on("oa:lifecycle:foreground", () => {
  onForegroundCallback?.();
});

ipcRenderer.on("oa:lifecycle:background", () => {
  onBackgroundCallback?.();
});

const bridge: PlatformBridge = {
  deviceName(): string {
    return String(ipcRenderer.sendSync("oa:bridge:deviceName") ?? "OpenAgents Desktop");
  },
  getSecureItem(key: string): string | undefined {
    const val = ipcRenderer.sendSync("oa:bridge:getSecureItem", key);
    return typeof val === "string" ? val : undefined;
  },
  setSecureItem(key: string, value: string): void {
    ipcRenderer.sendSync("oa:bridge:setSecureItem", key, value);
  },
  deleteSecureItem(key: string): void {
    ipcRenderer.sendSync("oa:bridge:deleteSecureItem", key);
  },
  discoverLanHosts(timeoutMs: number): Promise<string> {
    return ipcRenderer.invoke("oa:bridge:discoverLanHosts", timeoutMs) as Promise<string>;
  },
  resolveReverseDns(ip: string): Promise<string> {
    return ipcRenderer.invoke("oa:bridge:resolveReverseDns", ip) as Promise<string>;
  },
  copyToClipboard(text: string): void {
    ipcRenderer.send("oa:bridge:copyToClipboard", text);
  },
  haptic(_kind: string): void {
    // Desktop no-op.
  },
  openUrl(url: string): void {
    ipcRenderer.send("oa:bridge:openUrl", url);
  },
  openInAppBrowser(url: string): void {
    ipcRenderer.send("oa:bridge:openUrl", url);
  },
  setOnForeground(callback: (() => void) | undefined): void {
    onForegroundCallback = callback;
  },
  setOnBackground(callback: (() => void) | undefined): void {
    onBackgroundCallback = callback;
  },
  pickImage(): Promise<string> {
    return ipcRenderer.invoke("oa:bridge:pickImage") as Promise<string>;
  },
  scanQrCode(): Promise<string> {
    // Desktop hosts display QR codes for mobile rather than scanning via camera.
    return Promise.resolve("");
  },
  readDocumentFileSync(relPath: string): string | undefined {
    const val = ipcRenderer.sendSync("oa:bridge:readDocumentFileSync", relPath);
    return typeof val === "string" ? val : undefined;
  },
  writeDocumentFile(relPath: string, content: string): void {
    ipcRenderer.sendSync("oa:bridge:writeDocumentFile", relPath, content);
  },
};

const api: DesktopBridgeApi & DesktopWindowChromeApi = {
  bridge,
  bootState,
  updateTrafficLightPosition(
    input: TrafficLightPositionUpdateInput,
  ): Promise<TrafficLightPositionUpdateResult> {
    return ipcRenderer.invoke(
      DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
      input,
    ) as Promise<TrafficLightPositionUpdateResult>;
  },
  titlebarDoubleClick(): Promise<TitlebarDoubleClickResult> {
    return ipcRenderer.invoke(
      DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick,
    ) as Promise<TitlebarDoubleClickResult>;
  },
  onNativeThemeChanged(
    listener: (snapshot: DesktopNativeThemeSnapshot) => void,
  ): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: DesktopNativeThemeSnapshot,
    ) => {
      listener(payload);
    };
    ipcRenderer.on(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged, handler);
    return () => {
      ipcRenderer.removeListener(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged, handler);
    };
  },
  getSecureItem(key: string): string | undefined {
    const val = ipcRenderer.sendSync("oa:bridge:getSecureItem", key);
    return typeof val === "string" ? val : undefined;
  },
  setSecureItem(key: string, value: string): boolean {
    return ipcRenderer.sendSync("oa:bridge:setSecureItem", key, value) === true;
  },
  deleteSecureItem(key: string): boolean {
    return ipcRenderer.sendSync("oa:bridge:deleteSecureItem", key) === true;
  },
  getRuntimeInfo(): Promise<DesktopRuntimeInfo> {
    return ipcRenderer.invoke("oa:desktop:getRuntimeInfo") as Promise<DesktopRuntimeInfo>;
  },
  probeLocalServices(): Promise<readonly LocalServiceStatus[]> {
    return ipcRenderer.invoke("oa:desktop:probeLocalServices") as Promise<
      readonly LocalServiceStatus[]
    >;
  },
  getLocalBridgeInfo(): Promise<LocalBridgeInfo> {
    return ipcRenderer.invoke("oa:desktop:getLocalBridgeInfo") as Promise<LocalBridgeInfo>;
  },
  rotateBridgePairingCode(): Promise<LocalBridgeInfo> {
    return ipcRenderer.invoke("oa:desktop:rotateBridgePairingCode") as Promise<LocalBridgeInfo>;
  },
  setRemoteTunnelEnabled(enabled: boolean): Promise<LocalBridgeInfo> {
    return ipcRenderer.invoke("oa:desktop:setRemoteTunnelEnabled", enabled) as Promise<LocalBridgeInfo>;
  },
  showContextMenu(
    items: readonly ContextMenuItemDescriptor[],
    position?: { readonly x: number; readonly y: number },
  ): Promise<string | null> {
    return ipcRenderer.invoke("oa:desktop:showContextMenu", items, position) as Promise<
      string | null
    >;
  },
  revealPathInFileManager(targetPath: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:desktop:revealPath", targetPath) as Promise<boolean>;
  },
  openPathInTerminal(targetPath: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:desktop:openInTerminal", targetPath) as Promise<boolean>;
  },
  resolveConversationPath(threadId: string, conversationId?: string): Promise<string | null> {
    return ipcRenderer.invoke(
      "oa:desktop:resolveConversationPath",
      threadId,
      conversationId,
    ) as Promise<string | null>;
  },
  readWorkspaceFile(targetPath: string, baseCwd?: string): Promise<WorkspaceFileReadResult> {
    return ipcRenderer.invoke(
      "oa:desktop:readWorkspaceFile",
      targetPath,
      baseCwd,
    ) as Promise<WorkspaceFileReadResult>;
  },
  listWorkspaceDirectory(dirPath: string): Promise<WorkspaceDirectoryListResult> {
    return ipcRenderer.invoke(
      "oa:desktop:listWorkspaceDirectory",
      dirPath,
    ) as Promise<WorkspaceDirectoryListResult>;
  },
  writeWorkspaceFile(
    targetPath: string,
    content: string,
    options?: { readonly expectedMtimeMs?: number; readonly force?: boolean },
  ): Promise<WorkspaceFileWriteResult> {
    return ipcRenderer.invoke(
      "oa:desktop:writeWorkspaceFile",
      targetPath,
      content,
      options,
    ) as Promise<WorkspaceFileWriteResult>;
  },
  minimizeWindow(): void {
    ipcRenderer.send("oa:desktop:windowControl", "minimize");
  },
  maximizeWindow(): void {
    ipcRenderer.send("oa:desktop:windowControl", "maximize");
  },
  closeWindow(): void {
    ipcRenderer.send("oa:desktop:windowControl", "close");
  },
  getAgyStatus(): Promise<AgyStatus> {
    return ipcRenderer.invoke("oa:agy:status") as Promise<AgyStatus>;
  },
  listAcpAgents(forceRefresh?: boolean): Promise<readonly AcpAgentDescriptor[]> {
    return ipcRenderer.invoke(
      "oa:acp:listAgents",
      forceRefresh === true,
    ) as Promise<readonly AcpAgentDescriptor[]>;
  },
  saveAcpHarnessConfig(patch: AcpHarnessConfigPatch): Promise<readonly AcpAgentDescriptor[]> {
    return ipcRenderer.invoke(
      "oa:acp:saveHarnessConfig",
      patch,
    ) as Promise<readonly AcpAgentDescriptor[]>;
  },
  saveAntigravityProfile(
    profile: AntigravityAccountProfileInput,
  ): Promise<readonly AcpAgentDescriptor[]> {
    return ipcRenderer.invoke(
      "oa:acp:saveAntigravityProfile",
      profile,
    ) as Promise<readonly AcpAgentDescriptor[]>;
  },
  deleteAntigravityProfile(profileId: string): Promise<readonly AcpAgentDescriptor[]> {
    return ipcRenderer.invoke(
      "oa:acp:deleteAntigravityProfile",
      profileId,
    ) as Promise<readonly AcpAgentDescriptor[]>;
  },
  installAcpHarness(agentId: string): Promise<AcpHarnessInstallResult> {
    return ipcRenderer.invoke(
      "oa:acp:installHarness",
      agentId,
    ) as Promise<AcpHarnessInstallResult>;
  },
  onAcpHarnessInstallProgress(
    listener: (progress: AcpHarnessInstallProgress) => void,
  ): () => void {
    const handler = (_e: Electron.IpcRendererEvent, progress: AcpHarnessInstallProgress) =>
      listener(progress);
    ipcRenderer.on("oa:acp:installProgress", handler);
    return () => ipcRenderer.removeListener("oa:acp:installProgress", handler);
  },
  listPsionicLocalModels(): Promise<PsionicLocalModelsSnapshot> {
    return ipcRenderer.invoke(
      "oa:psionic:listLocalModels",
    ) as Promise<PsionicLocalModelsSnapshot>;
  },
  downloadPsionicModel(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:downloadModel",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  pausePsionicModelDownload(
    modelId: PsionicLocalModelId,
  ): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:pauseModelDownload",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  loadPsionicModel(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:loadModel",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  unloadPsionicModel(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:unloadModel",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  upgradePsionicModel(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:upgradeModel",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  redownloadPsionicModel(
    modelId: PsionicLocalModelId,
    options?: { readonly cleanAll?: boolean | undefined },
  ): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:redownloadModel",
      modelId,
      options,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  deletePsionicModel(modelId: PsionicLocalModelId): Promise<PsionicLocalModelActionResult> {
    return ipcRenderer.invoke(
      "oa:psionic:deleteModel",
      modelId,
    ) as Promise<PsionicLocalModelActionResult>;
  },
  onPsionicModelDownloadProgress(
    listener: (progress: PsionicModelDownloadSnapshot) => void,
  ): () => void {
    const handler = (_e: Electron.IpcRendererEvent, progress: PsionicModelDownloadSnapshot) =>
      listener(progress);
    ipcRenderer.on("oa:psionic:downloadProgress", handler);
    return () => ipcRenderer.removeListener("oa:psionic:downloadProgress", handler);
  },
  listActiveAcpRuns(): Promise<readonly ActiveAcpRunSnapshot[]> {
    return ipcRenderer.invoke("oa:acp:listActiveRuns") as Promise<
      readonly ActiveAcpRunSnapshot[]
    >;
  },
  pickDirectory(defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke("oa:agy:pickDirectory", defaultPath) as Promise<string | null>;
  },
  pickAttachments(defaultPath?: string): Promise<readonly AgyPromptAttachment[]> {
    return ipcRenderer.invoke("oa:agy:pickAttachments", defaultPath) as Promise<
      readonly AgyPromptAttachment[]
    >;
  },
  inspectWorkspace(cwd: string): Promise<WorkspaceGitInfo> {
    return ipcRenderer.invoke("oa:workspace:inspect", cwd) as Promise<WorkspaceGitInfo>;
  },
  switchGitBranch(
    cwd: string,
    branch: string,
    create?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke(
      "oa:workspace:switchBranch",
      cwd,
      branch,
      create === true,
    ) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  createGitWorktree(cwd: string, baseBranch?: string): Promise<CreateWorktreeResult> {
    return ipcRenderer.invoke(
      "oa:workspace:createWorktree",
      cwd,
      baseBranch,
    ) as Promise<CreateWorktreeResult>;
  },
  startAgyTurn(req: AgyTurnRequest): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:agy:startTurn", req) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  cancelAgyTurn(runId: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:agy:cancelTurn", runId) as Promise<boolean>;
  },
  onAgyEvent(listener: (event: AgyStreamEvent) => void): () => void {
    const handler = (_ipcEvent: Electron.IpcRendererEvent, payload: AgyStreamEvent) => {
      listener(payload);
    };
    ipcRenderer.on("oa:agy:event", handler);
    return () => {
      ipcRenderer.removeListener("oa:agy:event", handler);
    };
  },
  listAntigravityConversations(options?: {
    readonly query?: string;
    readonly limit?: number;
  }): Promise<readonly AntigravityConversationSummary[]> {
    return ipcRenderer.invoke("oa:antigravity:listConversations", options) as Promise<
      readonly AntigravityConversationSummary[]
    >;
  },
  importAntigravityConversation(conversationId: string): Promise<ImportedAntigravityConversation> {
    return ipcRenderer.invoke(
      "oa:antigravity:importConversation",
      conversationId,
    ) as Promise<ImportedAntigravityConversation>;
  },
  respondToAcpQuestion(
    answer: AgyQuestionAnswer,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:acp:respondQuestion", answer) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  listWorkspaceFiles(cwd: string, query?: string, limit?: number): Promise<readonly string[]> {
    return ipcRenderer.invoke("oa:workspace:listFiles", cwd, query, limit) as Promise<
      readonly string[]
    >;
  },
  getGitDiffSnapshot(cwd: string): Promise<GitDiffSnapshot> {
    return ipcRenderer.invoke("oa:workspace:getDiffSnapshot", cwd) as Promise<GitDiffSnapshot>;
  },
  stageGitFile(
    cwd: string,
    filePath: string,
    unstage?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:workspace:stageFile", cwd, filePath, unstage) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  discardGitFile(
    cwd: string,
    filePath: string,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:workspace:discardFile", cwd, filePath) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  commitGitChanges(
    cwd: string,
    message: string,
    stageAll?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:workspace:commit", cwd, message, stageAll) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  pushGitBranch(cwd: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:workspace:push", cwd) as Promise<{
      readonly ok: boolean;
      readonly error?: string;
    }>;
  },
  listGitWorktrees(cwd: string): Promise<readonly GitWorktreeEntry[]> {
    return ipcRenderer.invoke("oa:workspace:listWorktrees", cwd) as Promise<
      readonly GitWorktreeEntry[]
    >;
  },
  removeGitWorktree(
    cwd: string,
    worktreePath: string,
    force?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke(
      "oa:workspace:removeWorktree",
      cwd,
      worktreePath,
      force,
    ) as Promise<{ readonly ok: boolean; readonly error?: string }>;
  },
  listPairedDevices(): Promise<readonly PairedDeviceSummary[]> {
    return ipcRenderer.invoke("oa:desktop:listPairedDevices") as Promise<
      readonly PairedDeviceSummary[]
    >;
  },
  revokePairedDevice(deviceId: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:desktop:revokePairedDevice", deviceId) as Promise<boolean>;
  },
  notifyTurnCompleted(payload: {
    readonly title: string;
    readonly body: string;
    readonly threadId?: string;
  }): void {
    ipcRenderer.send("oa:desktop:notifyTurnCompleted", payload);
  },
  checkForUpdates(): Promise<DesktopUpdateStatus> {
    return ipcRenderer.invoke("oa:desktop:checkForUpdates") as Promise<DesktopUpdateStatus>;
  },
  getDevMainStatus(): Promise<DesktopDevMainStatus> {
    return ipcRenderer.invoke("oa:desktop:getDevMainStatus") as Promise<DesktopDevMainStatus>;
  },
  reloadFromMain(): Promise<DesktopDevMainReloadResult> {
    return ipcRenderer.invoke("oa:desktop:reloadFromMain") as Promise<DesktopDevMainReloadResult>;
  },
  onDevMainStatus(listener: (status: DesktopDevMainStatus) => void): () => void {
    const handler = (_e: Electron.IpcRendererEvent, payload: DesktopDevMainStatus) =>
      listener(payload);
    ipcRenderer.on("oa:desktop:devMainStatus", handler);
    return () => ipcRenderer.removeListener("oa:desktop:devMainStatus", handler);
  },
  openNewWindow(): void {
    ipcRenderer.send("oa:desktop:openNewWindow");
  },
  onMenuCommand(listener: (command: DesktopMenuCommand) => void): () => void {
    const handler = (_e: Electron.IpcRendererEvent, cmd: DesktopMenuCommand) => listener(cmd);
    ipcRenderer.on("oa:menu:command", handler);
    return () => ipcRenderer.removeListener("oa:menu:command", handler);
  },
  loadSqliteWorkspaceState(): Promise<{
    readonly threadsJson: string | null;
    readonly projectsJson: string | null;
  }> {
    return ipcRenderer.invoke("oa:sqlite:loadWorkspaceState") as Promise<{
      readonly threadsJson: string | null;
      readonly projectsJson: string | null;
    }>;
  },
  saveSqliteWorkspaceState(threadsJson: string, projectsJson: string): Promise<boolean> {
    return ipcRenderer.invoke(
      "oa:sqlite:saveWorkspaceState",
      threadsJson,
      projectsJson,
    ) as Promise<boolean>;
  },
  getAuthSession(): Promise<DesktopAuthSession | null> {
    return ipcRenderer.invoke("oa:auth:getSession") as Promise<DesktopAuthSession | null>;
  },
  startBrowserSignIn(): Promise<DesktopAuthResult> {
    return ipcRenderer.invoke("oa:auth:startBrowserSignIn") as Promise<DesktopAuthResult>;
  },
  cancelBrowserSignIn(): Promise<boolean> {
    return ipcRenderer.invoke("oa:auth:cancelBrowserSignIn") as Promise<boolean>;
  },
  signOut(): Promise<boolean> {
    return ipcRenderer.invoke("oa:auth:signOut") as Promise<boolean>;
  },
  getCloudAgentConfig(): Promise<CloudAgentConfig> {
    return ipcRenderer.invoke("oa:cloudAgent:getConfig") as Promise<CloudAgentConfig>;
  },
  setCloudAgentConfig(config: CloudAgentConfig): Promise<CloudAgentConfig> {
    return ipcRenderer.invoke("oa:cloudAgent:setConfig", config) as Promise<CloudAgentConfig>;
  },
  liftAgyAuthToCloud(
    override?: Partial<CloudAgentConfig>,
  ): Promise<CloudAgentAuthStatus & { readonly ok: boolean; readonly error?: string }> {
    return ipcRenderer.invoke("oa:cloudAgent:liftAuth", override) as Promise<
      CloudAgentAuthStatus & { readonly ok: boolean; readonly error?: string }
    >;
  },
  getAutopilotConfig(): Promise<AutopilotConfig> {
    return ipcRenderer.invoke("oa:autopilot:getConfig") as Promise<AutopilotConfig>;
  },
  setAutopilotConfig(patch: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
    return ipcRenderer.invoke("oa:autopilot:setConfig", patch) as Promise<AutopilotConfig>;
  },
  getAutopilotPresence(): Promise<AutopilotPresenceStatus> {
    return ipcRenderer.invoke("oa:autopilot:getPresence") as Promise<AutopilotPresenceStatus>;
  },
  getAutopilotAuditLog(limit?: number): Promise<AutopilotAuditEntry[]> {
    return ipcRenderer.invoke("oa:autopilot:getAuditLog", limit) as Promise<
      AutopilotAuditEntry[]
    >;
  },
  triggerAutopilotBrief(): Promise<boolean> {
    return ipcRenderer.invoke("oa:autopilot:triggerBrief") as Promise<boolean>;
  },
  onAutopilotBriefTrigger(listener: (payload: { readonly prompt: string }) => void): () => void {
    const handler = (_e: Electron.IpcRendererEvent, payload: { readonly prompt: string }) =>
      listener(payload);
    ipcRenderer.on("oa:autopilot:runBrief", handler);
    return () => ipcRenderer.removeListener("oa:autopilot:runBrief", handler);
  },
  listRoutines(): Promise<readonly RoutineRecord[]> {
    return ipcRenderer.invoke("oa:routines:list") as Promise<readonly RoutineRecord[]>;
  },
  upsertRoutine(routine: RoutineRecord): Promise<RoutineRecord | null> {
    return ipcRenderer.invoke("oa:routines:upsert", routine) as Promise<RoutineRecord | null>;
  },
  deleteRoutine(id: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:routines:delete", id) as Promise<boolean>;
  },
  listRoutineRuns(routineId: string, limit?: number): Promise<readonly RoutineRunRecord[]> {
    return ipcRenderer.invoke("oa:routines:listRuns", routineId, limit) as Promise<
      readonly RoutineRunRecord[]
    >;
  },
  runRoutineNow(
    id: string,
    options?: { readonly bypassGate?: boolean },
  ): Promise<RoutineRunRecord | null> {
    return ipcRenderer.invoke("oa:routines:runNow", id, options) as Promise<RoutineRunRecord | null>;
  },
  onRoutineRunRecorded(
    listener: (payload: {
      readonly run: RoutineRunRecord;
      readonly routine: RoutineRecord;
    }) => void,
  ): () => void {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { readonly run: RoutineRunRecord; readonly routine: RoutineRecord },
    ) => listener(payload);
    ipcRenderer.on("oa:routines:runRecorded", handler);
    return () => ipcRenderer.removeListener("oa:routines:runRecorded", handler);
  },
  listMemory(options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }): Promise<readonly MemoryRecord[]> {
    return ipcRenderer.invoke("oa:memory:list", options) as Promise<readonly MemoryRecord[]>;
  },
  upsertMemory(item: MemoryRecord): Promise<MemoryRecord | null> {
    return ipcRenderer.invoke("oa:memory:upsert", item) as Promise<MemoryRecord | null>;
  },
  deleteMemory(id: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:memory:delete", id) as Promise<boolean>;
  },
  listPersonas(options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }): Promise<readonly AgentPersonaRecord[]> {
    return ipcRenderer.invoke("oa:personas:list", options) as Promise<
      readonly AgentPersonaRecord[]
    >;
  },
  upsertPersona(persona: AgentPersonaRecord): Promise<AgentPersonaRecord | null> {
    return ipcRenderer.invoke("oa:personas:upsert", persona) as Promise<
      AgentPersonaRecord | null
    >;
  },
  deletePersona(id: string): Promise<boolean> {
    return ipcRenderer.invoke("oa:personas:delete", id) as Promise<boolean>;
  },
};

contextBridge.exposeInMainWorld("openAgentsDesktop", api);
