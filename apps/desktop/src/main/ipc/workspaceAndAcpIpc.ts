import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AcpHarnessConfigPatch,
  AcpHarnessInstallProgress,
  AcpHarnessInstallResult,
  AgyPromptAttachment,
  AgyQuestionAnswer,
  AgyStreamEvent,
  AgyTurnRequest,
  AntigravityAccountProfileInput,
  WorkspaceDirectoryListResult,
  WorkspaceFileReadResult,
  WorkspaceFileWriteResult,
} from "@openagentsinc/app-contracts";
import { BrowserWindow, dialog } from "electron";
import type { DesktopAcpManager } from "../acpBridge.ts";
import { installAcpHarnessBinary } from "../acp/harnessInstaller.ts";
import type { DesktopAgyManager } from "../agyBridge.ts";
import {
  importAntigravityConversation,
  listAntigravityConversations,
  resolveAntigravityConversationDiskPath,
} from "../antigravityImporter.ts";
import type { DesktopLocalBridgeServer } from "../localBridgeServer.ts";
import type { DesktopPsionicModelsService } from "../psionicModelsService.ts";
import type { DesktopSessionDb } from "../sessionDb.ts";
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitDiffSnapshot,
  inspectWorkspace,
  listGitWorktrees,
  listWorkspaceDirectory,
  listWorkspaceFiles,
  pushGitBranch,
  removeGitWorktree,
  stageGitFile,
  switchGitBranch,
} from "../workspaceGit.ts";
import type { TrustedIpc } from "./platformIpc.ts";

export interface WorkspaceAndAcpIpcDeps {
  readonly ipc: TrustedIpc;
  readonly userData: string;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly sessionDb: DesktopSessionDb;
  readonly agyManager: DesktopAgyManager;
  readonly acpManager: DesktopAcpManager;
  readonly psionicModelsService: DesktopPsionicModelsService;
  readonly localBridge: DesktopLocalBridgeServer;
  readonly startManagedTurn: (
    req: AgyTurnRequest,
    onEvent: (streamEvent: AgyStreamEvent) => void,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
}

export function registerWorkspaceAndAcpIpc(deps: WorkspaceAndAcpIpcDeps): void {
  const {
    ipc,
    userData,
    getMainWindow,
    sessionDb,
    agyManager,
    acpManager,
    psionicModelsService,
    localBridge,
    startManagedTurn,
  } = deps;

  ipc.handle(
    "oa:desktop:readWorkspaceFile",
    async (_event, targetPath: unknown, baseCwd?: unknown): Promise<WorkspaceFileReadResult> => {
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
    "oa:desktop:listWorkspaceDirectory",
    async (_event, dirPath: unknown): Promise<WorkspaceDirectoryListResult> =>
      listWorkspaceDirectory(typeof dirPath === "string" ? dirPath : ""),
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

  ipc.handle("oa:agy:status", async () => agyManager.getStatus());

  ipc.handle("oa:acp:listAgents", async (_event, forceRefresh?: unknown) =>
    acpManager.listAgents(forceRefresh === true),
  );

  ipc.handle("oa:acp:saveHarnessConfig", async (_event, rawPatch: unknown) => {
    if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
      throw new Error("Invalid harness config patch");
    }
    const rec = rawPatch as Record<string, unknown>;
    if (typeof rec.agentId !== "string" || !rec.agentId.trim()) {
      throw new Error("Harness agentId is required");
    }
    const patch: AcpHarnessConfigPatch = {
      agentId: rec.agentId.trim(),
      ...(rec.binaryPath === null || typeof rec.binaryPath === "string"
        ? { binaryPath: rec.binaryPath }
        : {}),
      ...(rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
        ? {
            env: Object.fromEntries(
              Object.entries(rec.env as Record<string, unknown>).filter(
                ([, v]) => v === null || typeof v === "string",
              ),
            ) as Record<string, string | null>,
          }
        : {}),
    };
    return acpManager.saveHarnessConfig(patch);
  });

  ipc.handle("oa:acp:saveAntigravityProfile", async (_event, rawProfile: unknown) => {
    if (!rawProfile || typeof rawProfile !== "object" || Array.isArray(rawProfile)) {
      throw new Error("Invalid Antigravity account profile");
    }
    const rec = rawProfile as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    const authMode = rec.authMode === "oauth" || rec.authMode === "adc" ? rec.authMode : null;
    if (!label) {
      throw new Error("Antigravity account label is required");
    }
    if (!authMode) {
      throw new Error('Antigravity authMode must be "oauth" or "adc"');
    }
    const input: AntigravityAccountProfileInput = {
      ...(typeof rec.id === "string" && rec.id.trim() ? { id: rec.id.trim() } : {}),
      label,
      authMode,
      ...(rec.gcpProject === null || typeof rec.gcpProject === "string"
        ? { gcpProject: rec.gcpProject }
        : {}),
      ...(rec.gcpLocation === null || typeof rec.gcpLocation === "string"
        ? { gcpLocation: rec.gcpLocation }
        : {}),
      ...(rec.adcCredentialsPath === null || typeof rec.adcCredentialsPath === "string"
        ? { adcCredentialsPath: rec.adcCredentialsPath }
        : {}),
    };
    return acpManager.saveAntigravityProfile(input);
  });

  ipc.handle("oa:acp:deleteAntigravityProfile", async (_event, rawProfileId: unknown) => {
    if (typeof rawProfileId !== "string" || !rawProfileId.trim()) {
      throw new Error("Antigravity profile ID is required");
    }
    return acpManager.deleteAntigravityProfile(rawProfileId.trim());
  });

  ipc.handle(
    "oa:acp:installHarness",
    async (_event, rawAgentId: unknown): Promise<AcpHarnessInstallResult> => {
      const agentId = typeof rawAgentId === "string" ? rawAgentId.trim() : "";
      if (!agentId) {
        return {
          ok: false,
          agentId: "",
          agents: await acpManager.listAgents(false),
          message: "Harness agentId is required.",
          error: "Harness agentId is required.",
        };
      }

      const emitProgress = (progress: AcpHarnessInstallProgress) => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
            win.webContents.send("oa:acp:installProgress", progress);
          }
        }
      };

      const installRes = await installAcpHarnessBinary(agentId, {
        onProgress: emitProgress,
      });

      emitProgress({
        agentId,
        stage: "probing",
        percent: 97,
        message: "Re-probing installed harness…",
      });
      const agents = await acpManager.listAgents(true);
      const refreshed = agents.find((a) => a.id === agentId);

      emitProgress({
        agentId,
        stage: installRes.ok ? "done" : "error",
        percent: installRes.ok ? 100 : undefined,
        message: installRes.ok
          ? refreshed?.ready
            ? `${refreshed.name} is installed and ready.`
            : installRes.message
          : (installRes.error ?? installRes.message),
      });

      return {
        ok: installRes.ok,
        agentId,
        binaryPath: refreshed?.binaryPath ?? installRes.binaryPath,
        version: refreshed?.version ?? installRes.version,
        agents,
        message:
          installRes.ok && refreshed?.ready
            ? `${refreshed.name} is installed and ready.`
            : installRes.message,
        ...(installRes.error ? { error: installRes.error } : {}),
        ...(installRes.logTail ? { logTail: installRes.logTail } : {}),
      };
    },
  );

  ipc.handle("oa:acp:listActiveRuns", async () => acpManager.getActiveRuns());

  ipc.handle("oa:psionic:listLocalModels", async () => psionicModelsService.listModels());
  ipc.handle("oa:psionic:downloadModel", async (_event, modelId: unknown) =>
    psionicModelsService.startDownload(modelId),
  );
  ipc.handle("oa:psionic:pauseModelDownload", async (_event, modelId: unknown) =>
    psionicModelsService.pauseDownload(modelId),
  );
  ipc.handle("oa:psionic:loadModel", async (_event, modelId: unknown) =>
    psionicModelsService.loadModel(modelId),
  );
  ipc.handle("oa:psionic:unloadModel", async (_event, modelId: unknown) =>
    psionicModelsService.unloadModel(modelId),
  );
  ipc.handle("oa:psionic:upgradeModel", async (_event, modelId: unknown) =>
    psionicModelsService.upgradeModel(modelId),
  );
  ipc.handle(
    "oa:psionic:redownloadModel",
    async (_event, modelId: unknown, rawOpts: unknown) => {
      const cleanAll = Boolean(
        rawOpts && typeof rawOpts === "object" && (rawOpts as { cleanAll?: unknown }).cleanAll === true,
      );
      return psionicModelsService.redownloadModel(modelId, { cleanAll });
    },
  );
  ipc.handle("oa:psionic:deleteModel", async (_event, modelId: unknown) =>
    psionicModelsService.deleteModel(modelId),
  );

  ipc.handle("oa:agy:pickDirectory", async (_event, defaultPath: unknown) => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: typeof defaultPath === "string" && defaultPath ? defaultPath : undefined,
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipc.handle("oa:agy:pickAttachments", async (_event, defaultPath: unknown) => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ["openFile", "multiSelections"],
      defaultPath: typeof defaultPath === "string" && defaultPath ? defaultPath : undefined,
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const attachments: AgyPromptAttachment[] = [];
    for (const filePath of res.filePaths) {
      const ext = path.extname(filePath).toLowerCase().replace(".", "");
      const imageMime =
        ext === "png"
          ? "image/png"
          : ext === "jpg" || ext === "jpeg"
            ? "image/jpeg"
            : ext === "webp"
              ? "image/webp"
              : ext === "gif"
                ? "image/gif"
                : undefined;
      if (imageMime) {
        try {
          const bytes = fs.readFileSync(filePath);
          attachments.push({
            id: `pick-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "image",
            name: path.basename(filePath),
            path: filePath,
            mimeType: imageMime,
            dataUrl: `data:${imageMime};base64,${bytes.toString("base64")}`,
          });
        } catch {
          // Ignore unreadable image files.
        }
      } else {
        attachments.push({
          id: `pick-file-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          kind: "file",
          name: path.basename(filePath),
          path: filePath,
        });
      }
    }
    return attachments;
  });

  ipc.handle("oa:workspace:inspect", async (_event, cwd: unknown) =>
    inspectWorkspace(typeof cwd === "string" ? cwd : ""),
  );

  ipc.handle(
    "oa:workspace:switchBranch",
    async (_event, cwd: unknown, branch: unknown, create?: unknown) => {
      if (typeof cwd !== "string" || typeof branch !== "string") {
        return { ok: false, error: "Invalid arguments" };
      }
      return switchGitBranch(cwd, branch, create === true);
    },
  );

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
    async (_event, cwd: unknown, query: unknown, limit: unknown) =>
      listWorkspaceFiles(
        typeof cwd === "string" ? cwd : "",
        typeof query === "string" ? query : "",
        typeof limit === "number" ? limit : 60,
      ),
  );

  ipc.handle("oa:workspace:getDiffSnapshot", async (_event, cwd: unknown) =>
    getGitDiffSnapshot(typeof cwd === "string" ? cwd : ""),
  );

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

  ipc.handle("oa:workspace:listWorktrees", async (_event, cwd: unknown) =>
    listGitWorktrees(typeof cwd === "string" ? cwd : ""),
  );

  ipc.handle(
    "oa:workspace:removeWorktree",
    async (_event, cwd: unknown, worktreePath: unknown, force: unknown) => {
      if (typeof cwd !== "string" || typeof worktreePath !== "string") {
        return { ok: false, error: "Invalid arguments" };
      }
      return removeGitWorktree(cwd, worktreePath, force === true);
    },
  );

  ipc.handle("oa:sqlite:loadWorkspaceState", async () => sessionDb.loadWorkspaceState());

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
}
