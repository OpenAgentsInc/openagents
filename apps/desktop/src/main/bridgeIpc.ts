import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentPersonaRecord,
  AgyQuestionAnswer,
  AgyTurnRequest,
  AutopilotConfig,
  AutopilotPresenceStatus,
  CloudAgentConfig,
  ContextMenuItemDescriptor,
  DesktopRuntimeInfo,
  LocalBridgeInfo,
  LocalServiceStatus,
  MemoryRecord,
  WorkspaceFileReadResult,
  WorkspaceFileWriteResult,
} from "@openagentsinc/app-contracts";
import {
  app,
  type BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  Notification,
  powerMonitor,
  safeStorage,
  shell,
} from "electron";
import { DesktopAcpManager } from "./acpBridge.ts";
import { DesktopAgyManager } from "./agyBridge.ts";
import {
  importAntigravityConversation,
  listAntigravityConversations,
  resolveAntigravityConversationDiskPath,
} from "./antigravityImporter.ts";
import {
  AutopilotAuditLogStore,
  recordStartupRecoveryTelemetry,
} from "./autopilotAuditLog.ts";
import { AutopilotNotificationGate } from "./autopilotPresence.ts";
import {
  AUTOPILOT_THREAD_ID,
  DesktopAutopilotRuntime,
} from "./autopilotRuntime.ts";
import {
  getDesktopCloudAgentConfig,
  liftLocalAgyAuthToCloud,
  setDesktopCloudAgentConfig,
} from "./cloudAgentMain.ts";
import { DesktopAuthManager } from "./desktopAuth.ts";
import { createTrustedIpc, type IpcSenderLike } from "./desktopIpc.ts";
import { DesktopDocumentStore } from "./documentStore.ts";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import {
  normalizeEntityId,
  normalizeMemoryRecordForIpc,
  normalizePersonaRecordForIpc,
  normalizeSyncListOptions,
} from "./memoryPersonasValidation.ts";
import { DesktopOpenTunnelManager } from "./openTunnelManager.ts";
import {
  DesktopRoutineCoordinator,
  MORNING_BRIEF_ROUTINE_ID,
} from "./routineBridge.ts";
import { createLocalAesGcmCipher, DesktopSecureStore } from "./secureStore.ts";
import { DesktopSessionDb } from "./sessionDb.ts";
import { checkDesktopUpdates } from "./updater.ts";
import { validateExternalUrl } from "./urlGuard.ts";
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitDiffSnapshot,
  inspectWorkspace,
  listGitWorktrees,
  listWorkspaceFiles,
  pushGitBranch,
  removeGitWorktree,
  stageGitFile,
  switchGitBranch,
} from "./workspaceGit.ts";

export interface BridgeIpcContext {
  readonly getMainWindow: () => BrowserWindow | null;
  readonly isTrustedWebContents: (sender: IpcSenderLike) => boolean;
  readonly rendererDir?: string;
  readonly openNewWindow?: () => void;
}

async function probeEndpoint(
  id: LocalServiceStatus["id"],
  label: string,
  url: string,
): Promise<LocalServiceStatus> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    return {
      id,
      label,
      url,
      reachable: res.status < 500,
      latencyMs: Date.now() - started,
      detail: `HTTP ${res.status}`,
    };
  } catch {
    return {
      id,
      label,
      url,
      reachable: false,
      latencyMs: null,
      detail: "Not running locally",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverMacBonjourHosts(timeoutMs: number): Promise<string> {
  if (process.platform !== "darwin") {
    return "[]";
  }
  const boundedMs = Math.max(250, Math.min(timeoutMs || 900, 3000));
  return new Promise((resolve) => {
    const child = execFile("dns-sd", ["-B", "_psionic._tcp", "local."], { timeout: boundedMs }, (_err, stdout) => {
      const hosts: Array<{ name: string; domain: string; serviceType: string }> = [];
      for (const line of String(stdout ?? "").split("\n")) {
        const match = line.match(/\bAdd\b.*\b_psionic\._tcp\.?\s+(.+)$/);
        if (match && match[1]) {
          hosts.push({
            name: match[1].trim(),
            domain: "local.",
            serviceType: "_psionic._tcp",
          });
        }
      }
      resolve(JSON.stringify(hosts));
    });
    setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited process.
      }
    }, boundedMs);
  });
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

  // Initial startup sync so Autopilot AGENTS.md has tracked projects and saved memory immediately.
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
          summary:
            run.summary ?? `Routine "${routine.title}" skipped by gate condition.`,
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
  const acpManager = new DesktopAcpManager();

  const startManagedTurn = async (
    req: AgyTurnRequest,
    onEvent: (streamEvent: import("@openagentsinc/app-contracts").AgyStreamEvent) => void,
  ) => {
    let effectiveReq: AgyTurnRequest = req;

    if (req.threadId === AUTOPILOT_THREAD_ID) {
      const autopilotDir = autopilotRuntime.getWorkspaceDir();
      syncAutopilotWorkspaceContext();

      // Only resume sessions that were originally initialized inside the real Autopilot workspace.
      // Any pre-existing repo/Antigravity session ID is dropped once so Autopilot boots cleanly.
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
      switchGitBranch: (cwd, branch) => switchGitBranch(cwd, branch),
      createGitWorktree: (cwd, baseBranch) => createGitWorktree(cwd, baseBranch),
      listAntigravityConversations: (opts) => listAntigravityConversations(opts),
      importAntigravityConversation: (id) => importAntigravityConversation(id),
      getCloudAgentConfig: () => {
        // Prefer long-lived static Cloud Agent token when handing config to paired Mobile,
        // falling back to the signed-in OpenAgents account token if no static token exists.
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
      const win = ctx.getMainWindow();
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send("oa:agy:event", streamEvent);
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

  ipc.onSync("oa:bridge:deviceName", (event) => {
    event.returnValue = os.hostname();
  });

  ipc.onSync("oa:bridge:getSecureItem", (event, key: unknown) => {
    event.returnValue = typeof key === "string" ? secureStore.get(key) : undefined;
  });

  ipc.onSync(
    "oa:bridge:setSecureItem",
    (event, key: unknown, value: unknown) => {
      if (typeof key !== "string" || typeof value !== "string") {
        event.returnValue = false;
        return;
      }
      try {
        secureStore.set(key, value);
        autopilotAuditLog.record({
          action: "secret.saved",
          targetId: key,
          summary: `Saved secure item "${key}"`,
          status: "ok",
        });
        event.returnValue = true;
      } catch (err) {
        console.error(
          `[DesktopSecureStore] Refused to store secure item "${key}":`,
          err instanceof Error ? err.message : String(err),
        );
        autopilotAuditLog.record({
          action: "secret.saved",
          targetId: key,
          summary: `Failed to save secure item "${key}"`,
          status: "error",
        });
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.onSync(
    "oa:bridge:deleteSecureItem",
    (event, key: unknown) => {
      if (typeof key !== "string") {
        event.returnValue = false;
        return;
      }
      try {
        secureStore.delete(key);
        event.returnValue = true;
      } catch (err) {
        console.error(
          `[DesktopSecureStore] Failed to delete secure item "${key}":`,
          err instanceof Error ? err.message : String(err),
        );
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.handle("oa:bridge:discoverLanHosts", async (_event, timeoutMs: unknown) => {
    return discoverMacBonjourHosts(typeof timeoutMs === "number" ? timeoutMs : 900);
  });

  ipc.handle("oa:bridge:resolveReverseDns", async (_event, ip: unknown) => {
    if (typeof ip !== "string" || ip.trim().length === 0) return "";
    try {
      const names = await dns.reverse(ip.trim());
      return names[0] ?? "";
    } catch {
      return "";
    }
  });

  ipc.on("oa:bridge:copyToClipboard", (_event, text: unknown) => {
    if (typeof text === "string") {
      clipboard.writeText(text);
    }
  });

  ipc.on("oa:bridge:openUrl", (_event, url: unknown) => {
    const valid = validateExternalUrl(typeof url === "string" ? url : "");
    if (valid) {
      void shell.openExternal(valid.toString());
    }
  });

  ipc.handle("oa:bridge:pickImage", async () => {
    const win = ctx.getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (res.canceled || res.filePaths.length === 0) return "";
    const filePath = res.filePaths[0]!;
    const bytes = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().replace(".", "");
    const mimeType =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : ext === "gif"
            ? "image/gif"
            : "image/png";
    return JSON.stringify({
      name: path.basename(filePath),
      mimeType,
      dataBase64: bytes.toString("base64"),
      width: 0,
      height: 0,
    });
  });

  ipc.onSync("oa:bridge:readDocumentFileSync", (event, relPath: unknown) => {
    try {
      event.returnValue = typeof relPath === "string" ? documentStore.readSync(relPath) : undefined;
    } catch {
      event.returnValue = undefined;
    }
  });

  ipc.onSync(
    "oa:bridge:writeDocumentFile",
    (event, relPath: unknown, content: unknown) => {
      try {
        if (typeof relPath === "string" && typeof content === "string") {
          documentStore.writeSync(relPath, content);
        }
        event.returnValue = true;
      } catch {
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.handle("oa:desktop:getRuntimeInfo", async (): Promise<DesktopRuntimeInfo> => ({
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? "unknown",
    nodeVersion: process.versions.node,
    appVersion: app.getVersion(),
    hostname: os.hostname(),
    // Avoid touching macOS Keychain on startup just to report runtime metadata.
    safeStorageAvailable: app.isPackaged ? true : secureStore.isEncrypted(),
  }));

  ipc.handle("oa:desktop:probeLocalServices", async (): Promise<readonly LocalServiceStatus[]> => {
    const info = await localBridgeReady;
    return Promise.all([
      probeEndpoint("desktop-acp-bridge", "Desktop ACP Bridge", `${info.loopbackUrl}/api/health`),
      probeEndpoint("psionic-daemon", "Psionic Daemon", "http://127.0.0.1:49375/api/info"),
      probeEndpoint("executor-local", "Executor Local", "http://127.0.0.1:4312/health"),
    ]);
  });

  ipc.handle("oa:desktop:getLocalBridgeInfo", async (): Promise<LocalBridgeInfo> => {
    await localBridgeReady;
    return localBridge.getInfo();
  });

  ipc.handle("oa:desktop:rotateBridgePairingCode", async (): Promise<LocalBridgeInfo> => {
    await localBridgeReady;
    return localBridge.rotatePairingCode();
  });

  ipc.handle(
    "oa:desktop:setRemoteTunnelEnabled",
    async (_event, enabled: unknown): Promise<LocalBridgeInfo> => {
      const info = await localBridgeReady;
      if (enabled === true) {
        const state = await openTunnelManager.enable(info.port);
        localBridge.setRemoteTunnelState(state);
      } else {
        const state = await openTunnelManager.disable();
        localBridge.setRemoteTunnelState(state);
      }
      return localBridge.getInfo();
    },
  );

  ipc.handle(
    "oa:desktop:showContextMenu",
    async (
      event,
      rawItems: unknown,
      rawPos: unknown,
    ): Promise<string | null> => {
      if (!Array.isArray(rawItems) || rawItems.length === 0) return null;
      const win = ctx.getMainWindow() ?? undefined;
      const pos =
        rawPos && typeof rawPos === "object"
          ? (rawPos as { x?: number; y?: number })
          : undefined;
      const items = rawItems as readonly ContextMenuItemDescriptor[];

      return new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (value: string | null) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };

        const template: MenuItemConstructorOptions[] = items.map((item) => {
          if (item.type === "separator") {
            return { type: "separator" };
          }
          return {
            label: item.label ?? "",
            enabled: item.enabled !== false,
            click: () => finish(item.id ?? null),
          };
        });

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window: win,
          x: typeof pos?.x === "number" ? Math.round(pos.x) : undefined,
          y: typeof pos?.y === "number" ? Math.round(pos.y) : undefined,
          callback: () => {
            setTimeout(() => finish(null), 20);
          },
        });
        void event;
      });
    },
  );

  ipc.handle("oa:desktop:revealPath", async (_event, targetPath: unknown): Promise<boolean> => {
    if (typeof targetPath !== "string" || !targetPath.trim()) return false;
    const resolved = path.resolve(targetPath.trim());
    if (!fs.existsSync(resolved)) return false;
    try {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        const err = await shell.openPath(resolved);
        return err === "";
      }
      shell.showItemInFolder(resolved);
      return true;
    } catch {
      return false;
    }
  });

  ipc.handle(
    "oa:desktop:readWorkspaceFile",
    async (
      _event,
      targetPath: unknown,
      baseCwd?: unknown,
    ): Promise<WorkspaceFileReadResult> => {
      if (typeof targetPath !== "string" || !targetPath.trim()) {
        return { ok: false, resolvedPath: "", error: "File path is empty." };
      }
      const raw = targetPath.trim().replace(/^~(?=\/|$)/, os.homedir());
      const resolved =
        path.isAbsolute(raw) || typeof baseCwd !== "string" || !baseCwd.trim()
          ? path.resolve(raw)
          : path.resolve(baseCwd.trim(), raw);

      if (!fs.existsSync(resolved)) {
        return { ok: false, resolvedPath: resolved, error: "File does not exist." };
      }
      try {
        const stat = fs.statSync(resolved);
        if (stat.isDirectory()) {
          return {
            ok: false,
            resolvedPath: resolved,
            isDirectory: true,
            error: "Path is a directory.",
          };
        }
        const MAX_EDITOR_BYTES = 2 * 1024 * 1024;
        if (stat.size > MAX_EDITOR_BYTES) {
          return {
            ok: false,
            resolvedPath: resolved,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
            tooLarge: true,
            error: `File is ${(stat.size / (1024 * 1024)).toFixed(1)} MB (editor limit is 2 MB).`,
          };
        }
        const buf = fs.readFileSync(resolved);
        const sampleLen = Math.min(buf.length, 8192);
        for (let i = 0; i < sampleLen; i++) {
          if (buf[i] === 0) {
            return {
              ok: false,
              resolvedPath: resolved,
              sizeBytes: stat.size,
              mtimeMs: stat.mtimeMs,
              isBinary: true,
              error: "Binary file cannot be edited as text.",
            };
          }
        }
        const content = buf.toString("utf8");
        const lineCount = content.length === 0 ? 1 : content.split(/\r\n|\r|\n/).length;
        return {
          ok: true,
          resolvedPath: resolved,
          content,
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
          lineCount,
        };
      } catch (err) {
        return {
          ok: false,
          resolvedPath: resolved,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipc.handle(
    "oa:desktop:writeWorkspaceFile",
    async (
      _event,
      targetPath: unknown,
      content: unknown,
      options?: { readonly expectedMtimeMs?: number; readonly force?: boolean },
    ): Promise<WorkspaceFileWriteResult> => {
      if (typeof targetPath !== "string" || !targetPath.trim() || typeof content !== "string") {
        return { ok: false, resolvedPath: "", error: "Invalid file path or content." };
      }
      const resolved = path.resolve(targetPath.trim().replace(/^~(?=\/|$)/, os.homedir()));
      try {
        if (
          !options?.force &&
          typeof options?.expectedMtimeMs === "number" &&
          fs.existsSync(resolved)
        ) {
          const currentStat = fs.statSync(resolved);
          if (Math.abs(currentStat.mtimeMs - options.expectedMtimeMs) > 25) {
            return {
              ok: false,
              resolvedPath: resolved,
              mtimeMs: currentStat.mtimeMs,
              conflict: true,
              error: "File changed on disk since it was opened. Reload or force save.",
            };
          }
        }
        fs.writeFileSync(resolved, content, "utf8");
        const nextStat = fs.statSync(resolved);
        return {
          ok: true,
          resolvedPath: resolved,
          mtimeMs: nextStat.mtimeMs,
          sizeBytes: nextStat.size,
        };
      } catch (err) {
        return {
          ok: false,
          resolvedPath: resolved,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipc.handle("oa:desktop:openInTerminal", async (_event, targetPath: unknown): Promise<boolean> => {
    if (typeof targetPath !== "string" || !targetPath.trim()) return false;
    const resolved = path.resolve(targetPath.trim());
    if (!fs.existsSync(resolved)) return false;
    if (process.platform === "darwin") {
      return new Promise<boolean>((resolve) => {
        execFile("open", ["-a", "Terminal", resolved], (err) => resolve(!err));
      });
    }
    const err = await shell.openPath(resolved);
    return err === "";
  });

  ipc.handle(
    "oa:desktop:resolveConversationPath",
    async (_event, rawThreadId: unknown, rawConversationId: unknown): Promise<string | null> => {
      const threadId = typeof rawThreadId === "string" ? rawThreadId.trim() : "";
      const conversationId =
        typeof rawConversationId === "string" ? rawConversationId.trim() : "";

      if (conversationId) {
        const agyPath = resolveAntigravityConversationDiskPath(conversationId);
        if (agyPath) return agyPath;
      }

      if (!threadId) return null;
      const safeId = (conversationId || threadId).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 128);
      if (!safeId) return null;

      try {
        const { threadsJson } = sessionDb.loadWorkspaceState();
        let matchedThread: unknown = null;
        if (threadsJson) {
          const parsed = JSON.parse(threadsJson) as Array<{ id?: string }>;
          if (Array.isArray(parsed)) {
            matchedThread = parsed.find((t) => t && t.id === threadId) ?? null;
          }
        }
        if (!matchedThread) return null;
        const convDir = path.join(userData, "conversations");
        fs.mkdirSync(convDir, { recursive: true, mode: 0o700 });
        const outPath = path.join(convDir, `${safeId}.json`);
        fs.writeFileSync(outPath, JSON.stringify(matchedThread, null, 2), { mode: 0o600 });
        return outPath;
      } catch {
        return null;
      }
    },
  );

  ipc.handle("oa:agy:status", async () => {
    return agyManager.getStatus();
  });

  ipc.handle("oa:acp:listAgents", async () => {
    return acpManager.listAgents();
  });

  ipc.handle("oa:agy:pickDirectory", async (_event, defaultPath: unknown) => {
    const win = ctx.getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: typeof defaultPath === "string" && defaultPath ? defaultPath : undefined,
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipc.handle("oa:workspace:inspect", async (_event, cwd: unknown) => {
    return inspectWorkspace(typeof cwd === "string" ? cwd : "");
  });

  ipc.handle("oa:workspace:switchBranch", async (_event, cwd: unknown, branch: unknown) => {
    if (typeof cwd !== "string" || typeof branch !== "string") {
      return { ok: false, error: "Invalid arguments" };
    }
    return switchGitBranch(cwd, branch);
  });

  ipc.handle("oa:workspace:createWorktree", async (_event, cwd: unknown, baseBranch: unknown) => {
    if (typeof cwd !== "string") {
      return { ok: false, error: "Invalid cwd" };
    }
    return createGitWorktree(cwd, typeof baseBranch === "string" ? baseBranch : undefined);
  });

  ipc.handle("oa:agy:startTurn", async (_event, rawReq: unknown) => {
    if (!rawReq || typeof rawReq !== "object") {
      return { ok: false, error: "Invalid turn request" };
    }
    const req = rawReq as AgyTurnRequest;
    return startManagedTurn(req, (streamEvent) => {
      localBridge.broadcastEvent(streamEvent);
    });
  });

  ipc.handle("oa:agy:cancelTurn", async (_event, runId: unknown) => {
    if (typeof runId !== "string") return false;
    return acpManager.cancelTurn(runId) || agyManager.cancelTurn(runId);
  });

  ipc.handle("oa:antigravity:listConversations", async (_event, rawOpts: unknown) => {
    const opts =
      rawOpts && typeof rawOpts === "object"
        ? (rawOpts as { query?: string; limit?: number })
        : undefined;
    return listAntigravityConversations({
      query: typeof opts?.query === "string" ? opts.query : undefined,
      limit: typeof opts?.limit === "number" ? opts.limit : undefined,
    });
  });

  ipc.handle("oa:antigravity:importConversation", async (_event, conversationId: unknown) => {
    if (typeof conversationId !== "string" || !conversationId.trim()) {
      return {
        ok: false,
        conversationId: "",
        title: "",
        cwd: "",
        updatedAt: Date.now(),
        messages: [],
        error: "Invalid conversation ID",
      };
    }
    return importAntigravityConversation(conversationId);
  });

  ipc.handle("oa:acp:respondQuestion", async (_event, rawAnswer: unknown) => {
    if (!rawAnswer || typeof rawAnswer !== "object") {
      return { ok: false, error: "Invalid question response" };
    }
    return acpManager.respondToQuestion(rawAnswer as AgyQuestionAnswer);
  });

  ipc.handle(
    "oa:workspace:listFiles",
    async (_event, cwd: unknown, query: unknown, limit: unknown) => {
      return listWorkspaceFiles(
        typeof cwd === "string" ? cwd : "",
        typeof query === "string" ? query : "",
        typeof limit === "number" ? limit : 60,
      );
    },
  );

  ipc.handle("oa:workspace:getDiffSnapshot", async (_event, cwd: unknown) => {
    return getGitDiffSnapshot(typeof cwd === "string" ? cwd : "");
  });

  ipc.handle(
    "oa:workspace:stageFile",
    async (_event, cwd: unknown, filePath: unknown, unstage: unknown) => {
      if (typeof cwd !== "string" || typeof filePath !== "string") {
        return { ok: false, error: "Invalid arguments" };
      }
      return stageGitFile(cwd, filePath, unstage === true);
    },
  );

  ipc.handle("oa:workspace:discardFile", async (_event, cwd: unknown, filePath: unknown) => {
    if (typeof cwd !== "string" || typeof filePath !== "string") {
      return { ok: false, error: "Invalid arguments" };
    }
    return discardGitFile(cwd, filePath);
  });

  ipc.handle(
    "oa:workspace:commit",
    async (_event, cwd: unknown, message: unknown, stageAll: unknown) => {
      if (typeof cwd !== "string" || typeof message !== "string") {
        return { ok: false, error: "Invalid arguments" };
      }
      return commitGitChanges(cwd, message, stageAll === true);
    },
  );

  ipc.handle("oa:workspace:push", async (_event, cwd: unknown) => {
    if (typeof cwd !== "string") return { ok: false, error: "Invalid cwd" };
    return pushGitBranch(cwd);
  });

  ipc.handle("oa:workspace:listWorktrees", async (_event, cwd: unknown) => {
    return listGitWorktrees(typeof cwd === "string" ? cwd : "");
  });

  ipc.handle(
    "oa:workspace:removeWorktree",
    async (_event, cwd: unknown, worktreePath: unknown, force: unknown) => {
      if (typeof cwd !== "string" || typeof worktreePath !== "string") {
        return { ok: false, error: "Invalid arguments" };
      }
      return removeGitWorktree(cwd, worktreePath, force === true);
    },
  );

  ipc.handle("oa:desktop:listPairedDevices", async () => {
    await localBridgeReady;
    return localBridge.listPairedDevices();
  });

  ipc.handle("oa:desktop:revokePairedDevice", async (_event, deviceId: unknown) => {
    await localBridgeReady;
    if (typeof deviceId !== "string") return false;
    return localBridge.revokePairedDevice(deviceId);
  });

  ipc.on("oa:desktop:notifyTurnCompleted", (_event, rawPayload: unknown) => {
    const win = ctx.getMainWindow();
    if (win && win.isFocused()) return;
    if (!rawPayload || typeof rawPayload !== "object") return;
    const payload = rawPayload as { title?: string; body?: string };
    const title = typeof payload.title === "string" && payload.title ? payload.title : "OpenAgents";
    const body = typeof payload.body === "string" ? payload.body : "Turn completed";
    void autopilotRuntime
      .evaluatePresence()
      .then((presence) => {
        const decision = autopilotNotificationGate.evaluate(
          {
            id: `turn-completed-${Date.now()}`,
            title,
            body,
            urgency: "urgent",
          },
          presence,
        );
        if (decision.action === "deliver") {
          showDesktopNotification(decision.notification.title, decision.notification.body);
        }
      })
      .catch(() => {
        showDesktopNotification(title, body);
      });
  });

  ipc.handle("oa:desktop:checkForUpdates", async () => {
    return checkDesktopUpdates();
  });

  ipc.on("oa:desktop:openNewWindow", () => {
    ctx.openNewWindow?.();
  });

  ipc.handle("oa:sqlite:loadWorkspaceState", async () => {
    return sessionDb.loadWorkspaceState();
  });

  ipc.handle(
    "oa:sqlite:saveWorkspaceState",
    async (_event, threadsJson: unknown, projectsJson: unknown) => {
      if (typeof threadsJson !== "string" || typeof projectsJson !== "string") return false;
      try {
        sessionDb.saveWorkspaceState(threadsJson, projectsJson);
        return true;
      } catch {
        return false;
      }
    },
  );

  ipc.handle("oa:auth:getSession", async () => {
    return authManager.getSession();
  });

  ipc.handle("oa:auth:startBrowserSignIn", async () => {
    return authManager.startBrowserSignIn();
  });

  ipc.handle("oa:auth:cancelBrowserSignIn", async () => {
    return authManager.cancelSignIn();
  });

  ipc.handle("oa:auth:signOut", async () => {
    return authManager.signOut();
  });

  ipc.handle("oa:cloudAgent:getConfig", async () => {
    const freshToken = await authManager.getFreshAccessToken();
    return getDesktopCloudAgentConfig(secureStore, freshToken);
  });

  ipc.handle("oa:cloudAgent:setConfig", async (_event, rawConfig: unknown) => {
    if (!rawConfig || typeof rawConfig !== "object") {
      const freshToken = await authManager.getFreshAccessToken();
      return getDesktopCloudAgentConfig(secureStore, freshToken);
    }
    const cfg = rawConfig as Partial<CloudAgentConfig>;
    return setDesktopCloudAgentConfig(secureStore, {
      url: typeof cfg.url === "string" ? cfg.url : "",
      token: typeof cfg.token === "string" ? cfg.token : "",
    });
  });

  ipc.handle("oa:cloudAgent:liftAuth", async (_event, rawOverride: unknown) => {
    const override =
      rawOverride && typeof rawOverride === "object"
        ? (rawOverride as Partial<CloudAgentConfig>)
        : undefined;
    const freshToken = await authManager.getFreshAccessToken();
    return liftLocalAgyAuthToCloud(secureStore, override, freshToken);
  });

  ipc.handle("oa:autopilot:getConfig", async () => {
    return autopilotRuntime.getConfig();
  });

  ipc.handle("oa:autopilot:setConfig", async (_event, rawPatch: unknown) => {
    const patch =
      rawPatch && typeof rawPatch === "object" ? (rawPatch as Partial<AutopilotConfig>) : {};
    const session = authManager.getSession();
    const updated = autopilotRuntime.setConfig(
      patch,
      getTrackedProjectCwds(),
      session?.displayName,
      getActiveMemories(),
      getActivePersonas(),
    );
    routineCoordinator.syncMorningBrief(updated, autopilotRuntime.buildMorningBriefPrompt());
    const changedKeys = Object.keys(patch).sort().join(", ");
    autopilotAuditLog.record({
      action: "config.updated",
      summary: changedKeys
        ? `Updated Autopilot config (${changedKeys})`
        : "Updated Autopilot config",
      status: "ok",
    });
    return updated;
  });

  ipc.handle("oa:autopilot:getAuditLog", async (_event, rawLimit: unknown) => {
    const limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? rawLimit : 50;
    return autopilotAuditLog.readRecent(limit);
  });

  ipc.handle("oa:autopilot:getPresence", async (): Promise<AutopilotPresenceStatus> => {
    const presence = await autopilotRuntime.evaluatePresence();
    return {
      state: presence.state,
      allowProactiveNotification: presence.allowProactiveNotification,
      suppressVisualPreview: presence.suppressVisualPreview,
      pendingNotificationCount: autopilotNotificationGate.getPendingCount(),
      reason: presence.reason,
      checkedAt: presence.checkedAt,
    };
  });

  ipc.handle("oa:autopilot:triggerBrief", async () => {
    routineCoordinator.syncMorningBrief(
      autopilotRuntime.getConfig(),
      autopilotRuntime.buildMorningBriefPrompt(),
    );
    return routineCoordinator.triggerMorningBrief();
  });

  ipc.handle("oa:routines:list", async () => {
    return routineCoordinator.listRoutines();
  });

  ipc.handle("oa:routines:upsert", async (_event, rawRoutine: unknown) => {
    return routineCoordinator.upsertRoutine(rawRoutine);
  });

  ipc.handle("oa:routines:delete", async (_event, id: unknown) => {
    if (typeof id !== "string") return false;
    return routineCoordinator.deleteRoutine(id);
  });

  ipc.handle("oa:routines:listRuns", async (_event, routineId: unknown, limit: unknown) => {
    if (typeof routineId !== "string") return [];
    return routineCoordinator.listRoutineRuns(
      routineId,
      typeof limit === "number" ? limit : 50,
    );
  });

  ipc.handle("oa:routines:runNow", async (_event, id: unknown, rawOptions: unknown) => {
    if (typeof id !== "string") return null;
    const bypassGate =
      Boolean(
        rawOptions &&
          typeof rawOptions === "object" &&
          (rawOptions as { bypassGate?: unknown }).bypassGate === true,
      );
    return routineCoordinator.runRoutineNow(id, { bypassGate });
  });

  ipc.handle("oa:memory:list", async (_event, rawOptions: unknown) => {
    return sessionDb.listMemoryItems(normalizeSyncListOptions(rawOptions));
  });

  ipc.handle("oa:memory:upsert", async (_event, rawItem: unknown) => {
    const normalized = normalizeMemoryRecordForIpc(rawItem);
    if (!normalized) return null;
    const saved = sessionDb.upsertMemoryItem(normalized);
    syncAutopilotWorkspaceContext();
    autopilotAuditLog.record({
      action: "memory.upsert",
      targetId: saved.id,
      summary: `Saved ${saved.category} memory (${saved.scope})`,
      status: "ok",
    });
    return saved;
  });

  ipc.handle("oa:memory:delete", async (_event, rawId: unknown) => {
    const id = normalizeEntityId(rawId);
    if (!id) return false;
    const deleted = sessionDb.deleteMemoryItem(id);
    if (deleted) {
      syncAutopilotWorkspaceContext();
      autopilotAuditLog.record({
        action: "memory.delete",
        targetId: id,
        summary: `Deleted memory ${id}`,
        status: "ok",
      });
    }
    return deleted;
  });

  ipc.handle("oa:personas:list", async (_event, rawOptions: unknown) => {
    return sessionDb.listPersonas(normalizeSyncListOptions(rawOptions));
  });

  ipc.handle("oa:personas:upsert", async (_event, rawPersona: unknown) => {
    const normalized = normalizePersonaRecordForIpc(rawPersona);
    if (!normalized) return null;
    const saved = sessionDb.upsertPersona(normalized);
    syncAutopilotWorkspaceContext();
    autopilotAuditLog.record({
      action: "persona.upsert",
      targetId: saved.id,
      summary: `Saved persona "${saved.name}" (${saved.role})`,
      status: "ok",
    });
    return saved;
  });

  ipc.handle("oa:personas:delete", async (_event, rawId: unknown) => {
    const id = normalizeEntityId(rawId);
    if (!id) return false;
    const deleted = sessionDb.deletePersona(id);
    if (deleted) {
      syncAutopilotWorkspaceContext();
      autopilotAuditLog.record({
        action: "persona.delete",
        targetId: id,
        summary: `Deleted persona ${id}`,
        status: "ok",
      });
    }
    return deleted;
  });

  app.on("will-quit", () => {
    ipc.dispose();
    powerMonitor.removeListener("resume", onPowerResume);
    routineCoordinator.stop();
    autopilotRuntime.stopScheduler();
    authManager.cancelSignIn();
    acpManager.disposeAll();
    sessionDb.close();
  });

  ipc.on("oa:desktop:windowControl", (_event, action: unknown) => {
    const win = ctx.getMainWindow();
    if (!win) return;
    if (action === "minimize") win.minimize();
    else if (action === "maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === "close") {
      win.close();
    }
  });
}
