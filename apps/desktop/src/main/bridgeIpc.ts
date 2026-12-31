import os from "node:os";
import path from "node:path";
import type {
  AgentPersonaRecord,
  AgyStreamEvent,
  AgyTurnRequest,
  LocalBridgeInfo,
  MemoryRecord,
} from "@openagentsinc/app-contracts";
import {
  app,
  BrowserWindow,
  ipcMain,
  Notification,
  powerMonitor,
  safeStorage,
  shell,
  systemPreferences,
} from "electron";
import { DesktopAcpManager } from "./acpBridge.ts";
import { HarnessConfigStore } from "./acp/harnessConfigStore.ts";
import { DesktopAgyManager } from "./agyBridge.ts";
import {
  importAntigravityConversation,
  listAntigravityConversations,
} from "./antigravityImporter.ts";
import {
  AutopilotAuditLogStore,
  recordStartupRecoveryTelemetry,
} from "./autopilotAuditLog.ts";
import { AutopilotNotificationGate } from "./autopilotPresence.ts";
import { AUTOPILOT_THREAD_ID, DesktopAutopilotRuntime } from "./autopilotRuntime.ts";
import { getDesktopCloudAgentConfig } from "./cloudAgentMain.ts";
import { DesktopAuthManager } from "./desktopAuth.ts";
import {
  createTrustedIpc,
  type IpcSenderLike,
  registerWindowChromeIpc,
} from "./desktopIpc.ts";
import { DesktopDevMainReloader } from "./devMainReloader.ts";
import { DesktopDocumentStore } from "./documentStore.ts";
import { registerAutopilotAndAuthIpc } from "./ipc/autopilotAndAuthIpc.ts";
import { registerPlatformIpc } from "./ipc/platformIpc.ts";
import { registerWorkspaceAndAcpIpc } from "./ipc/workspaceAndAcpIpc.ts";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import { DesktopOpenTunnelManager } from "./openTunnelManager.ts";
import { DesktopRoutineCoordinator, MORNING_BRIEF_ROUTINE_ID } from "./routineBridge.ts";
import { createLocalAesGcmCipher, DesktopSecureStore } from "./secureStore.ts";
import { DesktopSessionDb } from "./sessionDb.ts";
import { validateExternalUrl } from "./urlGuard.ts";
import { createGitWorktree, inspectWorkspace, switchGitBranch } from "./workspaceGit.ts";

export interface BridgeIpcContext {
  readonly getMainWindow: () => BrowserWindow | null;
  readonly isTrustedWebContents: (sender: IpcSenderLike) => boolean;
  readonly rendererDir?: string;
  readonly openNewWindow?: () => void;
}

export function registerBridgeIpc(ctx: BridgeIpcContext): void {
  const userData = app.getPath("userData");
  // Never poke macOS Keychain (`safeStorage`) on unpackaged / ad-hoc-signed builds —
  // use a local `0600` AES-256-GCM vault so opening OpenAgents never triggers a Keychain password prompt.
  const cipher = app.isPackaged
    ? safeStorage
    : createLocalAesGcmCipher(path.join(userData, "local-vault.key"));
  const secureStore = new DesktopSecureStore(
    path.join(userData, "secure-store.v1.json"),
    cipher,
  );
  const authManager = new DesktopAuthManager({
    secureStore,
    openExternal: async (url) => {
      const safe = validateExternalUrl(url);
      if (!safe) throw new Error("Blocked non-HTTPS auth URL");
      await shell.openExternal(safe.toString());
    },
    onSignedInFocus: () => {
      const win = ctx.getMainWindow();
      if (win && !win.isDestroyed()) {
        win.show();
        win.focus();
      }
    },
  });
  const documentStore = new DesktopDocumentStore(path.join(userData, "documents"));
  const sessionDb = new DesktopSessionDb(path.join(userData, "openagents-desktop.sqlite"), {
    threadsJsonPath: path.join(userData, "documents", "agy-threads.v1.json"),
    projectsJsonPath: path.join(userData, "documents", "agy-projects.v1.json"),
    bridgeSessionsJsonPath: path.join(userData, "bridge-sessions.v1.json"),
  });
  const agyManager = new DesktopAgyManager();
  const autopilotRuntime = new DesktopAutopilotRuntime(userData);
  const autopilotNotificationGate = new AutopilotNotificationGate();
  const autopilotAuditLog = new AutopilotAuditLogStore({
    logFilePath: path.join(userData, "logs", "autopilot-audit.jsonl"),
  });

  recordStartupRecoveryTelemetry(autopilotAuditLog, {
    secureStoreRecovery: secureStore.getRecoveryInfo(),
    sessionDbRecovery: sessionDb.getRecoveryInfo(),
  });

  const showDesktopNotification = (title: string, body: string): void => {
    const win = ctx.getMainWindow();
    if (win && win.isFocused()) return;
    if (Notification.isSupported()) {
      const n = new Notification({ title, body, silent: false });
      n.on("click", () => {
        win?.show();
        win?.focus();
      });
      n.show();
    }
    if (process.platform === "darwin" && app.dock) {
      app.dock.bounce("informational");
    }
  };

  const getTrackedProjectCwds = (): string[] => {
    try {
      const state = sessionDb.loadWorkspaceState();
      if (!state.projectsJson) return [];
      const parsed = JSON.parse(state.projectsJson) as Array<{ cwd?: string }>;
      return Array.isArray(parsed)
        ? parsed.map((p) => (typeof p?.cwd === "string" ? p.cwd : "")).filter(Boolean)
        : [];
    } catch {
      return [];
    }
  };

  const getActiveMemories = (): readonly MemoryRecord[] => {
    try {
      return sessionDb.listMemoryItems();
    } catch {
      return [];
    }
  };

  const getActivePersonas = (): readonly AgentPersonaRecord[] => {
    try {
      return sessionDb.listPersonas();
    } catch {
      return [];
    }
  };

  const syncAutopilotWorkspaceContext = (): void => {
    try {
      const session = authManager.getSession();
      autopilotRuntime.syncWorkspaceContext(
        getTrackedProjectCwds(),
        session?.displayName,
        getActiveMemories(),
        getActivePersonas(),
      );
    } catch {
      // Best-effort: never fail startup, turn dispatch, or memory/persona DB writes on disk error.
    }
  };

  syncAutopilotWorkspaceContext();

  const dispatchAutopilotPromptToRenderer = (prompt: string): boolean => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    syncAutopilotWorkspaceContext();
    win.webContents.send("oa:autopilot:runBrief", { prompt });
    return true;
  };

  const routineCoordinator = new DesktopRoutineCoordinator({
    db: sessionDb,
    dispatchPrompt: (prompt) => dispatchAutopilotPromptToRenderer(prompt),
    presenceEvaluator: () => autopilotRuntime.evaluatePresence(),
    notificationGate: autopilotNotificationGate,
    onNotification: (notification) => {
      showDesktopNotification(notification.title, notification.body);
    },
    onRunRecorded: (run, routine) => {
      if (routine.id === MORNING_BRIEF_ROUTINE_ID && run.status === "succeeded") {
        autopilotAuditLog.record({
          action: "morning_brief.dispatched",
          targetId: routine.id,
          summary: run.summary ?? "Morning Brief dispatched to Autopilot.",
          status: "ok",
        });
      } else if (run.status === "skipped-gate") {
        autopilotAuditLog.record({
          action: "routine.skipped_gate",
          targetId: routine.id,
          summary: run.summary ?? `Routine "${routine.title}" skipped by gate condition.`,
          status: "skipped",
        });
      } else if (run.status === "failed") {
        autopilotAuditLog.record({
          action: "routine.failed",
          targetId: routine.id,
          summary: run.summary ?? `Routine "${routine.title}" failed.`,
          status: "error",
        });
      } else {
        autopilotAuditLog.record({
          action: "routine.run",
          targetId: routine.id,
          summary: run.summary ?? `Routine "${routine.title}" completed (${run.status}).`,
          status: "ok",
        });
      }

      const win = ctx.getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("oa:routines:runRecorded", { run, routine });
      }
    },
  });

  routineCoordinator.syncMorningBrief(
    autopilotRuntime.getConfig(),
    autopilotRuntime.buildMorningBriefPrompt(),
  );
  routineCoordinator.start();

  const onPowerResume = (): void => {
    void routineCoordinator.handleSystemResume();
  };
  powerMonitor.on("resume", onPowerResume);
  const acpManager = new DesktopAcpManager({
    configStore: new HarnessConfigStore(secureStore),
  });

  const startManagedTurn = async (
    req: AgyTurnRequest,
    onEvent: (streamEvent: AgyStreamEvent) => void,
  ) => {
    let effectiveReq: AgyTurnRequest = req;

    if (req.threadId === AUTOPILOT_THREAD_ID) {
      const autopilotDir = autopilotRuntime.getWorkspaceDir();
      syncAutopilotWorkspaceContext();

      const nextConversationId = autopilotRuntime.hasKnownSession(req.conversationId)
        ? req.conversationId
        : undefined;
      const isFirstAutopilotTurn = !nextConversationId;

      effectiveReq = {
        ...req,
        cwd: autopilotDir,
        conversationId: nextConversationId,
        prompt: autopilotRuntime.buildWirePrompt(
          req.prompt,
          isFirstAutopilotTurn,
          getActiveMemories(),
          getActivePersonas(),
        ),
      };
    }

    return acpManager.startTurn(effectiveReq, (streamEvent) => {
      if (
        req.threadId === AUTOPILOT_THREAD_ID &&
        streamEvent.type === "init" &&
        streamEvent.conversationId
      ) {
        autopilotRuntime.recordKnownSession(streamEvent.conversationId);
      }
      onEvent(streamEvent);
    });
  };

  const localBridge = new DesktopLocalBridgeServer({
    appVersion: app.getVersion(),
    hostName: os.hostname(),
    identityFilePath: path.join(userData, "bridge-identity.v1.json"),
    pairedDevicesFilePath: path.join(userData, "paired-devices.v1.json"),
    sessionsFilePath: path.join(userData, "bridge-sessions.v1.json"),
    sessionDb,
    handlers: {
      getAgyStatus: () => agyManager.getStatus(),
      listAcpAgents: () => acpManager.listAgents(),
      startAgyTurn: startManagedTurn,
      cancelAgyTurn: (runId) => acpManager.cancelTurn(runId) || agyManager.cancelTurn(runId),
      inspectWorkspace: (cwd) => inspectWorkspace(cwd),
      switchGitBranch: (cwd, branch, create) => switchGitBranch(cwd, branch, create),
      createGitWorktree: (cwd, baseBranch) => createGitWorktree(cwd, baseBranch),
      listAntigravityConversations: (opts) => listAntigravityConversations(opts),
      importAntigravityConversation: (id) => importAntigravityConversation(id),
      getCloudAgentConfig: () => {
        const staticCfg = getDesktopCloudAgentConfig(secureStore, null);
        if (staticCfg.token) return staticCfg;
        return getDesktopCloudAgentConfig(secureStore, authManager.getAccessToken());
      },
      listRoutines: () => routineCoordinator.listRoutines(),
      upsertRoutine: (raw) => routineCoordinator.upsertRoutine(raw),
      deleteRoutine: (id) => routineCoordinator.deleteRoutine(id),
      listRoutineRuns: (routineId, limit) => routineCoordinator.listRoutineRuns(routineId, limit),
      runRoutineNow: (id, options) => routineCoordinator.runRoutineNow(id, options),
    },
    onBroadcastEvent: (streamEvent) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send("oa:agy:event", streamEvent);
        }
      }
    },
  });
  const openTunnelManager = new DesktopOpenTunnelManager({
    configPath: path.join(userData, "remote-tunnel.v1.json"),
    storageDir: path.join(userData, "opentunnel"),
    onStateChange: (state) => {
      localBridge.setRemoteTunnelState(state);
    },
  });
  localBridge.setRemoteTunnelState(openTunnelManager.getState());
  const localBridgeReady: Promise<LocalBridgeInfo> = localBridge.start().then((info) => {
    void openTunnelManager.startIfEnabled(info.port);
    return localBridge.getInfo();
  });

  app.on("before-quit", () => {
    void openTunnelManager.stop();
    void localBridge.stop();
    agyManager.disposeAll();
    acpManager.disposeAll();
  });

  const ipc = createTrustedIpc(ipcMain, {
    isTrustedWebContents: ctx.isTrustedWebContents,
    frameUrlPolicy: {
      devUrl: process.env.OPENAGENTS_DESKTOP_DEV_URL,
      rendererDir: ctx.rendererDir ?? path.resolve(__dirname, "../renderer"),
    },
    onRejected: (channel, reason) => {
      console.warn(`[DesktopIpc] Rejected untrusted IPC on "${channel}": ${reason}`);
    },
  });

  const devMainReloader = new DesktopDevMainReloader({
    isPackaged: app.isPackaged,
    onStatusChange: (status) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send("oa:desktop:devMainStatus", status);
        }
      }
    },
    quitApp: () => {
      app.quit();
    },
  });
  devMainReloader.start();
  const onDevMainWindowFocus = (): void => {
    devMainReloader.notifyWindowFocused();
  };
  app.on("browser-window-focus", onDevMainWindowFocus);

  registerPlatformIpc({
    ipc,
    getMainWindow: ctx.getMainWindow,
    openNewWindow: ctx.openNewWindow,
    secureStore,
    documentStore,
    autopilotAuditLog,
    autopilotRuntime,
    autopilotNotificationGate,
    localBridge,
    localBridgeReady,
    openTunnelManager,
    devMainReloader,
    showDesktopNotification,
  });

  registerWorkspaceAndAcpIpc({
    ipc,
    userData,
    getMainWindow: ctx.getMainWindow,
    sessionDb,
    agyManager,
    acpManager,
    localBridge,
    startManagedTurn,
  });

  registerAutopilotAndAuthIpc({
    ipc,
    secureStore,
    authManager,
    sessionDb,
    autopilotRuntime,
    autopilotNotificationGate,
    autopilotAuditLog,
    routineCoordinator,
    getTrackedProjectCwds,
    getActiveMemories,
    getActivePersonas,
    syncAutopilotWorkspaceContext,
  });

  app.on("will-quit", () => {
    ipc.dispose();
    app.removeListener("browser-window-focus", onDevMainWindowFocus);
    devMainReloader.stop();
    powerMonitor.removeListener("resume", onPowerResume);
    routineCoordinator.stop();
    autopilotRuntime.stopScheduler();
    authManager.cancelSignIn();
    acpManager.disposeAll();
    sessionDb.close();
  });

  registerWindowChromeIpc(ipc, {
    resolveWindow: (event) => {
      const senderWindow = BrowserWindow.fromWebContents(
        event.sender as unknown as Electron.WebContents,
      );
      return senderWindow ?? ctx.getMainWindow();
    },
    platform: process.platform,
    getMacDoubleClickAction: () =>
      systemPreferences.getUserDefault("AppleActionOnDoubleClick", "string"),
  });
}
