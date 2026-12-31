import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AcpAgentDescriptor,
  AcpHarnessConfigPatch,
  AgyQuestionAnswer,
  AgyQuestionRequest,
  AgyStreamEvent,
  AgyTurnRequest,
} from "@openagentsinc/app-contracts";
import {
  AcpRpcError,
  AcpStdioConnection,
  DEFAULT_KILL_GRACE_MS,
} from "./acp/connection.ts";
import { HarnessConfigStore } from "./acp/harnessConfigStore.ts";
import {
  buildAcpPromptBlocks,
  dispatchAcpSessionUpdate,
  extractAcpModelsFromSessionResult,
  parseAcpElicitationRequest,
} from "./acp/parsing.ts";
import {
  AcpCrashLoopGuard,
  buildElicitationResponsePayload,
  probeAcpAgentSpec,
} from "./acp/sessionHelpers.ts";
import {
  type AcpAgentSpec,
  buildShellEnv,
  getAcpAgentSpecs,
  resolveAcpLaunchTarget,
  resolveExecutable,
} from "./acp/specs.ts";

export {
  type AcpConnectionCloseInfo,
  type AcpConnectionOptions,
  type AcpRequestOptions,
  AcpRpcError,
  type AcpRpcErrorCode,
  type AcpRpcErrorDetails,
  AcpStdioConnection,
  type AcpTransportKind,
} from "./acp/connection.ts";
export {
  buildAcpPromptBlocks,
  dispatchAcpSessionUpdate,
  extractAcpModelsFromSessionResult,
  extractAcpPlanSteps,
  extractAcpToolCall,
  extractAntigravityFocus,
  isAntigravityChildToolCall,
  parseAcpElicitationRequest,
  resolveRelativeToolTarget,
  selectAllowAllPermissionOption,
} from "./acp/parsing.ts";
export {
  type AcpAgentSpec,
  buildShellEnv,
  getAcpAgentSpecs,
  type ResolvedAcpLaunchTarget,
  resolveAcpLaunchTarget,
  resolveBundledPsionicAcpWorkerPath,
  resolveBundledPsionicBinDir,
  resolveExecutable,
} from "./acp/specs.ts";
export {
  type AcpUtilityProcessTransport,
  type AcpUtilityProcessTransportOptions,
  makeAcpUtilityProcessTransport,
  resolveElectronUtilityProcessFork,
  type UtilityProcessForkFn,
  type UtilityProcessForkOptions,
  type UtilityProcessLike,
} from "./acp/utilityProcessTransport.ts";

/**
 * Default inactivity timeout for `session/prompt`: MUST remain `null` (disabled).
 * Multi-hour scheduled Autopilot loops (e.g. 10-minute cron schedules) and silent
 * subagents routinely wait >5 minutes between parent ACP updates; dead subprocesses
 * reject immediately on `exit`/`close`/`error`, and user cancellation sends `session/cancel`.
 */
export const DEFAULT_PROMPT_IDLE_TIMEOUT_MS: number | null = null;
const DEFAULT_CRASH_WINDOW_MS = 60_000;
const DEFAULT_MAX_CRASHES_IN_WINDOW = 3;
const DEFAULT_CANCEL_GRACE_MS = 5_000;

function extractConfirmedConfigOptionValue(
  response: Record<string, unknown>,
  configId: string,
): string | null {
  const options = response.configOptions;
  if (!Array.isArray(options)) return null;
  for (const item of options) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.id === configId && typeof rec.currentValue === "string" && rec.currentValue.trim()) {
      return rec.currentValue.trim();
    }
  }
  return null;
}

interface WarmThreadSession {
  readonly agentId: string;
  readonly cwd: string;
  readonly conn: AcpStdioConnection;
  sessionId: string;
  configOptionIds: readonly string[];
  currentModel: string | null;
  preferredDefaultModel: string | null;
  currentEffort: string | null;
}

export interface DesktopAcpManagerOptions {
  readonly specs?: readonly AcpAgentSpec[];
  readonly resolveExecutable?: (spec: AcpAgentSpec) => string | null;
  readonly configStore?: HarnessConfigStore;
  readonly promptIdleTimeoutMs?: number | null;
  readonly crashWindowMs?: number;
  readonly maxCrashesInWindow?: number;
  readonly cancelGraceMs?: number;
  readonly killGraceMs?: number;
  readonly now?: () => number;
}

interface ActiveRunEntry {
  session: WarmThreadSession;
  cancelled: boolean;
  cancelTimer?: NodeJS.Timeout;
}

export class DesktopAcpManager {
  private readonly env = buildShellEnv();
  private readonly specs: readonly AcpAgentSpec[];
  private readonly resolveBin: (spec: AcpAgentSpec) => string | null;
  private readonly configStore: HarnessConfigStore;
  private readonly promptIdleTimeoutMs: number | null;
  private readonly maxCrashesInWindow: number;
  private readonly cancelGraceMs: number;
  private readonly killGraceMs: number;
  private readonly crashGuard: AcpCrashLoopGuard;
  private cachedAgents: AcpAgentDescriptor[] | null = null;
  private readonly threadSessions = new Map<string, WarmThreadSession>();
  private readonly activeRuns = new Map<string, ActiveRunEntry>();
  private readonly pendingQuestions = new Map<
    string,
    {
      readonly runId: string;
      readonly threadId: string;
      readonly conn: AcpStdioConnection;
      readonly question: AgyQuestionRequest;
      readonly onEvent: (event: AgyStreamEvent) => void;
      readonly respond: (result: Record<string, unknown>) => void;
    }
  >();

  constructor(options: DesktopAcpManagerOptions = {}) {
    this.specs = options.specs ?? getAcpAgentSpecs();
    this.resolveBin = options.resolveExecutable ?? resolveExecutable;
    this.configStore = options.configStore ?? new HarnessConfigStore();
    this.promptIdleTimeoutMs =
      options.promptIdleTimeoutMs === undefined
        ? DEFAULT_PROMPT_IDLE_TIMEOUT_MS
        : options.promptIdleTimeoutMs;
    this.maxCrashesInWindow = options.maxCrashesInWindow ?? DEFAULT_MAX_CRASHES_IN_WINDOW;
    this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.crashGuard = new AcpCrashLoopGuard({
      crashWindowMs: options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS,
      maxCrashesInWindow: this.maxCrashesInWindow,
      now: options.now ?? (() => Date.now()),
    });
  }

  getCrashLoopRetryAfterMs(agentId: string): number {
    return this.crashGuard.getRetryAfterMs(agentId);
  }

  private evictSessionIfMatches(threadId: string, conn: AcpStdioConnection): void {
    if (this.threadSessions.get(threadId)?.conn === conn) {
      this.threadSessions.delete(threadId);
    }
  }

  private clearPendingQuestionsForRun(runId: string): void {
    for (const [requestId, entry] of this.pendingQuestions.entries()) {
      if (entry.runId === runId) {
        this.pendingQuestions.delete(requestId);
      }
    }
  }

  private hasPendingQuestionsForRun(runId: string): boolean {
    for (const entry of this.pendingQuestions.values()) {
      if (entry.runId === runId) return true;
    }
    return false;
  }

  resolveDefaultCwd(): string {
    const workDir = path.join(os.homedir(), "work");
    try {
      if (fs.statSync(workDir).isDirectory()) return workDir;
    } catch {
      // Fall back to home directory.
    }
    return os.homedir();
  }

  private resolveEffectiveBinaryPath(spec: AcpAgentSpec): {
    readonly binaryPath: string | null;
    readonly customBinaryPath: string | null;
  } {
    const customPath = this.configStore.getConfig(spec.id).binaryPath ?? null;
    if (customPath) {
      try {
        fs.accessSync(customPath, fs.constants.X_OK);
        return { binaryPath: customPath, customBinaryPath: customPath };
      } catch {
        return { binaryPath: null, customBinaryPath: customPath };
      }
    }
    return { binaryPath: this.resolveBin(spec), customBinaryPath: null };
  }

  private buildAgentEnv(spec: AcpAgentSpec): NodeJS.ProcessEnv {
    const customEnv = this.configStore.getConfig(spec.id).env;
    const baseEnv: NodeJS.ProcessEnv =
      spec.id === "maple"
        ? (() => {
            const scrubbed: NodeJS.ProcessEnv = { ...this.env };
            delete scrubbed.OA_SESSION_SECRET;
            delete scrubbed.OPENAGENTS_API_KEY;
            return scrubbed;
          })()
        : this.env;
    if (!customEnv || Object.keys(customEnv).length === 0) {
      return baseEnv;
    }
    return { ...baseEnv, ...customEnv };
  }

  async probeAgent(spec: AcpAgentSpec): Promise<AcpAgentDescriptor> {
    const { binaryPath, customBinaryPath } = this.resolveEffectiveBinaryPath(spec);
    return probeAcpAgentSpec({
      spec,
      binaryPath,
      customBinaryPath,
      configuredEnvKeys: this.configStore.getConfiguredEnvKeys(spec.id),
      cwd: this.resolveDefaultCwd(),
      env: this.buildAgentEnv(spec),
      killGraceMs: this.killGraceMs,
    });
  }

  async listAgents(forceRefresh = false): Promise<readonly AcpAgentDescriptor[]> {
    if (this.cachedAgents && !forceRefresh) {
      return this.cachedAgents;
    }
    const results = await Promise.all(this.specs.map((spec) => this.probeAgent(spec)));
    this.cachedAgents = results;
    return results;
  }

  async saveHarnessConfig(patch: AcpHarnessConfigPatch): Promise<readonly AcpAgentDescriptor[]> {
    this.configStore.applyPatch(patch);
    const agentId = patch.agentId.trim();
    for (const [threadId, session] of this.threadSessions.entries()) {
      if (session.agentId === agentId) {
        session.conn.dispose();
        this.threadSessions.delete(threadId);
      }
    }
    this.crashGuard.reset(agentId);
    this.cachedAgents = null;
    return this.listAgents(true);
  }

  private async ensureSession(
    req: AgyTurnRequest,
    spec: AcpAgentSpec,
    binaryPath: string,
    cwd: string,
  ): Promise<{ readonly session: WarmThreadSession; readonly reused: boolean }> {
    const existing = this.threadSessions.get(req.threadId);
    if (existing && existing.agentId === spec.id && existing.cwd === cwd && existing.conn.isAlive()) {
      return { session: existing, reused: true };
    }
    if (existing) {
      existing.conn.dispose();
      this.threadSessions.delete(req.threadId);
    }

    const retryAfterMs = this.getCrashLoopRetryAfterMs(spec.id);
    if (retryAfterMs > 0) {
      const waitSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      throw new AcpRpcError(
        `ACP agent ${spec.name} crashed ${this.maxCrashesInWindow} times recently; pausing respawn for ${waitSeconds}s`,
        { code: "CRASH_LOOP", method: "initialize" },
      );
    }

    const agentEnv = this.buildAgentEnv(spec);
    const launchTarget = resolveAcpLaunchTarget(spec, { binaryPath, env: agentEnv });
    if (!launchTarget) {
      throw new Error(`${spec.name} (${spec.command}) is not installed`);
    }
    const launchEnv: NodeJS.ProcessEnv = launchTarget.envOverrides
      ? { ...agentEnv, ...launchTarget.envOverrides }
      : agentEnv;

    const conn = new AcpStdioConnection(
      launchTarget.binaryPath,
      launchTarget.args,
      cwd,
      launchEnv,
      {
        killGraceMs: this.killGraceMs,
        transportKind: launchTarget.transportKind,
        serviceName: spec.name,
      },
    );
    conn.setCloseHandler((info) => {
      this.evictSessionIfMatches(req.threadId, conn);
      if (!info.expected) {
        this.crashGuard.recordUnexpectedCrash(spec.id);
      }
    });

    try {
      await conn.request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "openagents-desktop", version: "1.0.0" },
        },
        10_000,
      );

      let sessionId = "";
      let sessionRes: Record<string, unknown> = {};

      if (req.conversationId) {
        const resumeMethods =
          spec.id === "antigravity" ? ["session/resume", "session/load"] : ["session/load"];
        for (const method of resumeMethods) {
          try {
            sessionRes = await conn.request(
              method,
              { sessionId: req.conversationId, cwd, mcpServers: [] },
              10_000,
            );
            sessionId =
              typeof sessionRes.sessionId === "string" ? sessionRes.sessionId : req.conversationId;
            if (sessionId) break;
          } catch {
            if (!conn.isAlive()) break;
          }
        }
      }

      if (!sessionId) {
        sessionRes = await conn.request("session/new", { cwd, mcpServers: [] }, 12_000);
        sessionId = typeof sessionRes.sessionId === "string" ? sessionRes.sessionId : "";
        if (!sessionId) {
          throw new Error(`ACP agent ${spec.name} did not return a sessionId`);
        }
      }

      const extracted = extractAcpModelsFromSessionResult(sessionRes, spec.id);

      if (spec.preferredMode && extracted.configOptionIds.includes("mode")) {
        try {
          await conn.request(
            "session/set_config_option",
            { sessionId, configId: "mode", value: spec.preferredMode },
            5000,
          );
        } catch {
          // Non-fatal if agent rejects mode change.
        }
      }

      const warm: WarmThreadSession = {
        agentId: spec.id,
        cwd,
        conn,
        sessionId,
        configOptionIds: extracted.configOptionIds,
        currentModel: extracted.rawCurrentModel,
        preferredDefaultModel: extracted.defaultModel,
        currentEffort: null,
      };
      this.threadSessions.set(req.threadId, warm);
      return { session: warm, reused: false };
    } catch (err) {
      conn.dispose();
      this.evictSessionIfMatches(req.threadId, conn);
      throw err;
    }
  }

  private async configureSessionForTurn(
    session: WarmThreadSession,
    req: AgyTurnRequest,
  ): Promise<void> {
    const desiredModel =
      req.model && req.model.trim().length > 0 ? req.model.trim() : session.preferredDefaultModel;

    if (
      desiredModel &&
      session.configOptionIds.includes("model") &&
      desiredModel !== session.currentModel
    ) {
      try {
        const res = await session.conn.request(
          "session/set_config_option",
          { sessionId: session.sessionId, configId: "model", value: desiredModel },
          8000,
        );
        const confirmed = extractConfirmedConfigOptionValue(res, "model");
        session.currentModel = confirmed ?? desiredModel;
      } catch (err) {
        if (!session.conn.isAlive()) throw err;
      }
    }

    const effortConfigId = session.configOptionIds.includes("thought_level")
      ? "thought_level"
      : session.configOptionIds.includes("reasoning_effort")
        ? "reasoning_effort"
        : null;
    if (req.effort && effortConfigId && req.effort !== session.currentEffort) {
      const effortValue =
        effortConfigId === "reasoning_effort" && req.effort === "none" ? "off" : req.effort;
      try {
        const res = await session.conn.request(
          "session/set_config_option",
          { sessionId: session.sessionId, configId: effortConfigId, value: effortValue },
          5000,
        );
        const confirmed = extractConfirmedConfigOptionValue(res, effortConfigId);
        session.currentEffort = confirmed ?? req.effort;
      } catch (err) {
        if (!session.conn.isAlive()) throw err;
      }
    }
  }

  startTurn(
    req: AgyTurnRequest,
    onEvent: (event: AgyStreamEvent) => void,
  ): { readonly ok: boolean; readonly error?: string } {
    const agentId = req.agentId || "antigravity";
    const spec = this.specs.find((s) => s.id === agentId);
    if (!spec) return { ok: false, error: `Unknown ACP agent: ${agentId}` };
    const { binaryPath, customBinaryPath } = this.resolveEffectiveBinaryPath(spec);
    if (!binaryPath) {
      return {
        ok: false,
        error: customBinaryPath
          ? `${spec.name} custom binary "${customBinaryPath}" was not found or is not executable`
          : `${spec.name} (${spec.command}) is not installed`,
      };
    }
    const prompt = req.prompt.trim();
    if (!prompt) return { ok: false, error: "Prompt cannot be empty" };
    const cwd = req.cwd && fs.existsSync(req.cwd) ? req.cwd : this.resolveDefaultCwd();

    void (async () => {
      const startedMs = Date.now();
      let runEntry: ActiveRunEntry | null = null;
      let activeSession: WarmThreadSession | null = null;
      try {
        let ensured = await this.ensureSession(req, spec, binaryPath, cwd);
        activeSession = ensured.session;
        runEntry = { session: activeSession, cancelled: false };
        this.activeRuns.set(req.runId, runEntry);

        try {
          await this.configureSessionForTurn(activeSession, req);
        } catch (err) {
          if (ensured.reused && !activeSession.conn.isAlive() && !runEntry.cancelled) {
            activeSession.conn.dispose();
            this.evictSessionIfMatches(req.threadId, activeSession.conn);
            ensured = await this.ensureSession(req, spec, binaryPath, cwd);
            activeSession = ensured.session;
            runEntry.session = activeSession;
            await this.configureSessionForTurn(activeSession, req);
          } else {
            throw err;
          }
        }

        const session = activeSession;
        onEvent({
          type: "init",
          runId: req.runId,
          threadId: req.threadId,
          conversationId: session.sessionId,
          cwd,
          permissionMode: "always-proceed",
        });

        let fullText = "";
        const updateStepsCallIds = new Set<string>();
        const updateFocusCallIds = new Set<string>();

        session.conn.setServerRequestHandler((rpcId, method, params, respond) => {
          if (
            method === "elicitation/create" ||
            method === "session/request_elicitation" ||
            method === "ask_question"
          ) {
            const requestId = `q-${req.runId}-${String(rpcId)}`;
            const parsed = parseAcpElicitationRequest(params, {
              requestId,
              runId: req.runId,
              threadId: req.threadId,
            });
            if (!parsed) {
              respond({ action: "decline" });
              return true;
            }
            this.pendingQuestions.set(requestId, {
              runId: req.runId,
              threadId: req.threadId,
              conn: session.conn,
              question: parsed,
              onEvent,
              respond,
            });
            session.conn.pauseActivityTimeouts();
            onEvent({
              type: "question",
              runId: req.runId,
              threadId: req.threadId,
              question: parsed,
            });
            return true;
          }
          return false;
        });

        session.conn.setNotificationHandler((method, params) => {
          if (method !== "session/update") return;
          dispatchAcpSessionUpdate(params, {
            runId: req.runId,
            threadId: req.threadId,
            sessionId: session.sessionId,
            cwd,
            updateStepsCallIds,
            updateFocusCallIds,
            onDeltaText: (chunk) => {
              fullText += chunk;
            },
            onEvent,
          });
        });

        const promptBlocks = buildAcpPromptBlocks(prompt, req.attachments);
        let promptRes: Record<string, unknown>;
        try {
          promptRes = await session.conn.request(
            "session/prompt",
            { sessionId: session.sessionId, prompt: promptBlocks },
            { timeoutMs: this.promptIdleTimeoutMs, resetOnActivity: true },
          );
        } catch (err) {
          if (err instanceof AcpRpcError && err.code === "TIMEOUT") {
            session.conn.notify("session/cancel", { sessionId: session.sessionId });
            session.conn.dispose();
            this.evictSessionIfMatches(req.threadId, session.conn);
          }
          throw err;
        }

        this.crashGuard.reset(spec.id);
        onEvent({
          type: "result",
          runId: req.runId,
          threadId: req.threadId,
          conversationId: session.sessionId,
          status: typeof promptRes.stopReason === "string" ? promptRes.stopReason : "end_turn",
          response: fullText,
          durationSeconds: (Date.now() - startedMs) / 1000,
        });
        onEvent({
          type: "done",
          runId: req.runId,
          threadId: req.threadId,
          exitCode: 0,
          cancelled: runEntry.cancelled,
        });
      } catch (err) {
        if (!runEntry?.cancelled) {
          onEvent({
            type: "error",
            runId: req.runId,
            threadId: req.threadId,
            message: err instanceof Error ? err.message : "ACP turn failed",
          });
        }
        onEvent({
          type: "done",
          runId: req.runId,
          threadId: req.threadId,
          exitCode: runEntry?.cancelled ? 0 : 1,
          cancelled: runEntry?.cancelled ?? false,
        });
      } finally {
        if (runEntry?.cancelTimer) {
          clearTimeout(runEntry.cancelTimer);
          runEntry.cancelTimer = undefined;
        }
        if (activeSession) {
          activeSession.conn.setNotificationHandler(null);
          activeSession.conn.setServerRequestHandler(null);
          activeSession.conn.resumeActivityTimeouts();
        }
        this.clearPendingQuestionsForRun(req.runId);
        this.activeRuns.delete(req.runId);
      }
    })();

    return { ok: true };
  }

  respondToQuestion(answer: AgyQuestionAnswer): { readonly ok: boolean; readonly error?: string } {
    const entry = this.pendingQuestions.get(answer.requestId);
    if (!entry) {
      return { ok: false, error: "Question request expired or already answered" };
    }
    this.pendingQuestions.delete(answer.requestId);
    entry.respond(buildElicitationResponsePayload(entry.question, answer));

    if (!this.hasPendingQuestionsForRun(entry.runId)) {
      entry.conn.resumeActivityTimeouts();
    }

    entry.onEvent({
      type: "question_resolved",
      runId: entry.runId,
      threadId: entry.threadId,
      requestId: answer.requestId,
    });
    return { ok: true };
  }

  cancelTurn(runId: string): boolean {
    const entry = this.activeRuns.get(runId);
    if (!entry) return false;
    entry.cancelled = true;
    try {
      entry.session.conn.notify("session/cancel", { sessionId: entry.session.sessionId });
    } catch {
      // Ignore notify errors.
    }
    if (this.cancelGraceMs > 0 && !entry.cancelTimer) {
      entry.cancelTimer = setTimeout(() => {
        entry.cancelTimer = undefined;
        if (this.activeRuns.get(runId) === entry) {
          entry.session.conn.dispose();
        }
      }, this.cancelGraceMs);
      entry.cancelTimer.unref?.();
    }
    return true;
  }

  disposeAll(): void {
    for (const entry of this.activeRuns.values()) {
      if (entry.cancelTimer) {
        clearTimeout(entry.cancelTimer);
        entry.cancelTimer = undefined;
      }
    }
    for (const session of this.threadSessions.values()) {
      session.conn.dispose();
    }
    this.threadSessions.clear();
    this.activeRuns.clear();
    this.pendingQuestions.clear();
  }
}
