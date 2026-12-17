// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q programmatic control coordinator, discovery manifest, and loopback HTTP/SSE/OpenAI server)
/**
 * Unified Programmatic Control Plane for Agent Q (`packages/agent/src/q/programmaticControl.ts`).
 *
 * Powers both:
 * 1. **Live OpenAgents Desktop Loopback Control (`127.0.0.1:<port>`)** — discovered via an
 *    atomic `0600` manifest (`~/.openagents/desktop-control.json` / `<userData>/desktop-control.json`),
 *    allowing external scripts, CLIs (`oa-desktop agent-q`), OpenAI SDKs (`/v1/chat/completions`),
 *    and MCP clients (`/mcp/openagents`) to inspect, drive, stream, and steer Agent Q with
 *    optional real-time two-way synchronization into the live Electron Desktop UI (`syncUi`).
 * 2. **Headless Embedded Programmatic Sessions (`createProgrammaticAgentQ`)** — running the
 *    exact same `OpenAgentsEngine` + `QSymbolicStateLedger` + Step-0 + Class-E `<exec_call>`
 *    stack in Node/CI/Docker without Electron.
 */
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  parseTBenchSlashCommand,
  redactCloudTunnelInvitesInText,
  type ComposerTBenchTaskOption
} from "@openagentsinc/shared/composer.ts"
import { parseComposerDelegateCommand } from "@openagentsinc/shared/composer-delegates.ts"
import type {
  InteractionChoice,
  InteractionDeliveryChannel
} from "@openagentsinc/shared/interactions.ts"
import {
  AGENT_Q_CONTEXT_TOKENS,
  AGENT_Q_DISPLAY_NAME,
  AGENT_Q_MODEL_OPTION_ID,
  AGENT_Q_OUTPUT_TOKENS
} from "../agentQProviderPlugin.ts"
import {
  getFastPathTelemetryForEngine,
  listFastPathRulesForEngine,
  mineFastPathCandidatesForEngine,
  registerFastPathRuleForEngine,
  removeFastPathRuleForEngine,
  testFastPathPromptForEngine,
  updateFastPathRuleForEngine,
  verifyFastPathRulesForEngine
} from "./fastpath/programmaticFastPathHandlers.ts"
import type { AntigravityDelegateManager } from "../delegates/antigravityDelegateManager.ts"
import type { ClaudeDelegateManager } from "../delegates/claudeDelegateManager.ts"
import type {
  EngineTurnStats,
  OpenAgentsEngineEvent
} from "../engine/engineTypes.ts"
import type { OpenAgentsEngine } from "../OpenAgentsEngine.ts"
import { QClassEModuleRegistry } from "./classE/classERouter.ts"
import {
  QSovereignDelegateOrchestrator,
  type LoopbackProviderProxyHandle,
  type QExternalCodingDelegateTarget
} from "./delegates/sovereignDelegates.ts"
import {
  dispatchProgrammaticHttpRequest,
  type ProgrammaticControlHttpSurface
} from "./programmaticHttpRouter.ts"
import { dispatchProgrammaticWebRequest } from "./programmaticWebAdapter.ts"
import {
  synthesizeAgentQSessionInteraction,
  type SynthesizedAgentQInteractionResult
} from "./symbolicInteractions.ts"
import {
  TBenchPracticeCoordinator,
  type TBenchCatalogOptions
} from "./tbench/index.ts"
import {
  DESKTOP_CONTROL_MANIFEST_FILENAME,
  type AgentQActivityRecord,
  type AgentQConnectedHostSummary,
  type AgentQControlStatus,
  type AgentQDesktopUiBridge,
  type AgentQExternalDelegateRequest,
  type AgentQExternalDelegateResponse,
  type AgentQExternalDelegatesStatus,
  type AgentQRoutingSnapshot,
  type AgentQSessionDetail,
  type AgentQSessionMessage,
  type AgentQSessionSummary,
  type AgentQStreamEvent,
  type AgentQTurnRequest,
  type AgentQTurnResult,
  type AgentQUiControlCommand,
  type DesktopControlDiscoveryManifest
} from "./programmaticTypes.ts"
import { discoverConnectedInferenceHosts } from "./remoteInferenceDiscovery.ts"

export * from "./programmaticTypes.ts"

export function isProcessPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    return (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: unknown }).code === "EPERM"
    )
  }
}

export function resolveDesktopControlManifestTargets(opts?: {
  readonly explicitPath?: string | undefined
  readonly userDataDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly includeHomeDefault?: boolean | undefined
}): ReadonlyArray<string> {
  const out: Array<string> = []
  const seen = new Set<string>()
  const push = (candidate: string | undefined) => {
    const clean = candidate?.trim()
    if (!clean) return
    const abs = path.resolve(clean)
    if (seen.has(abs)) return
    seen.add(abs)
    out.push(abs)
  }

  push(opts?.explicitPath ?? process.env["OPENAGENTS_DESKTOP_CONTROL_FILE"])
  if (opts?.userDataDir) {
    push(path.join(opts.userDataDir, DESKTOP_CONTROL_MANIFEST_FILENAME))
  } else if (process.env["OA_USER_DATA_DIR"]?.trim()) {
    push(path.join(process.env["OA_USER_DATA_DIR"]!.trim(), DESKTOP_CONTROL_MANIFEST_FILENAME))
  }
  if (opts?.includeHomeDefault !== false) {
    const home = opts?.homeDir ?? process.env["HOME"] ?? os.homedir()
    if (home) {
      push(path.join(home, ".openagents", DESKTOP_CONTROL_MANIFEST_FILENAME))
    }
  }
  return out
}

export function writeDesktopControlManifest(
  manifest: DesktopControlDiscoveryManifest,
  opts?: {
    readonly explicitPath?: string | undefined
    readonly userDataDir?: string | undefined
    readonly homeDir?: string | undefined
    readonly includeHomeDefault?: boolean | undefined
  }
): ReadonlyArray<string> {
  const targets = resolveDesktopControlManifestTargets(opts)
  const written: Array<string> = []
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`
  for (const target of targets) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      const tmp = `${target}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
      fs.writeFileSync(tmp, serialized, { mode: 0o600 })
      fs.renameSync(tmp, target)
      written.push(target)
    } catch {
      // Best-effort discovery write on read-only test mounts.
    }
  }
  return written
}

export function removeDesktopControlManifest(
  paths: ReadonlyArray<string>,
  expectedPid = process.pid
): void {
  for (const filePath of paths) {
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
      if (typeof parsed["pid"] === "number" && parsed["pid"] !== expectedPid) {
        continue
      }
      fs.unlinkSync(filePath)
    } catch {
      // Ignore cleanup race.
    }
  }
}

export function discoverDesktopControlManifest(opts?: {
  readonly explicitPath?: string | undefined
  readonly userDataDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly skipPidCheck?: boolean | undefined
}): { readonly manifest: DesktopControlDiscoveryManifest; readonly sourcePath: string } | null {
  const candidates = resolveDesktopControlManifestTargets({
    ...opts,
    includeHomeDefault: true
  })
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
      const pid = typeof raw["pid"] === "number" ? raw["pid"] : 0
      const baseUrl = typeof raw["baseUrl"] === "string" ? raw["baseUrl"].trim() : ""
      const bearerToken = typeof raw["bearerToken"] === "string" ? raw["bearerToken"].trim() : ""
      if (!baseUrl || !bearerToken || pid <= 0) continue
      if (!opts?.skipPidCheck && !isProcessPidAlive(pid)) continue
      const manifest: DesktopControlDiscoveryManifest = {
        version: 1,
        pid,
        baseUrl,
        mcpUrl:
          typeof raw["mcpUrl"] === "string" && raw["mcpUrl"].trim().length > 0
            ? raw["mcpUrl"].trim()
            : `${baseUrl}/mcp/openagents`,
        openAiBaseUrl:
          typeof raw["openAiBaseUrl"] === "string" && raw["openAiBaseUrl"].trim().length > 0
            ? raw["openAiBaseUrl"].trim()
            : `${baseUrl}/v1`,
        bearerToken,
        startedAtMs: typeof raw["startedAtMs"] === "number" ? raw["startedAtMs"] : 0,
        activeCwd: typeof raw["activeCwd"] === "string" ? raw["activeCwd"] : process.cwd(),
        selectedModel:
          typeof raw["selectedModel"] === "string" ? raw["selectedModel"] : AGENT_Q_MODEL_OPTION_ID,
        ...(typeof raw["appVersion"] === "string" ? { appVersion: raw["appVersion"] } : {})
      }
      return { manifest, sourcePath: filePath }
    } catch {
      continue
    }
  }
  return null
}

interface MutableSessionRecord {
  readonly id: string
  sessionId: string | null
  readonly origin: "ui" | "programmatic"
  model: string
  cwd: string
  title: string
  status: "idle" | "running" | "completed" | "failed" | "stopped"
  readonly createdAtMs: number
  updatedAtMs: number
  readonly messages: Array<AgentQSessionMessage>
  readonly pendingPermissions: Map<
    string,
    Extract<OpenAgentsEngineEvent, { readonly kind: "permission_asked" }>
  >
  readonly pendingQuestions: Map<
    string,
    Extract<OpenAgentsEngineEvent, { readonly kind: "question_asked" }>
  >
  activeAssistantDraft: {
    startedAtMs: number
    reply: string
    thought: string
    activities: Array<AgentQActivityRecord>
  } | null
}

interface ActiveTurnWaiter {
  readonly conversationId: string
  readonly startedAtMs: number
  readonly resolve: (result: AgentQTurnResult) => void
  timer: ReturnType<typeof setTimeout> | null
}

const deriveSessionTitle = (prompt: string, fallback: string): string => {
  const firstLine = prompt.replace(/\s+/g, " ").trim()
  if (!firstLine) return fallback
  return firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine
}

export class AgentQControlCoordinator {
  private readonly engine: OpenAgentsEngine
  private readonly uiBridge: AgentQDesktopUiBridge | null
  private readonly antigravityDelegate: AntigravityDelegateManager | null
  private readonly claudeDelegate: ClaudeDelegateManager | null
  readonly sovereignOrchestrator: QSovereignDelegateOrchestrator | null
  readonly tbench: TBenchPracticeCoordinator
  readonly inferControl?: ProgrammaticControlHttpSurface["inferControl"]
  private readonly unsubscribeEngine: () => void
  private readonly sessions = new Map<string, MutableSessionRecord>()
  private readonly waiters = new Map<string, Array<ActiveTurnWaiter>>()
  private readonly sessionSubscribers = new Map<string, Set<(ev: AgentQStreamEvent) => void>>()
  private readonly globalSubscribers = new Set<(ev: AgentQStreamEvent) => void>()

  constructor(opts: {
    readonly engine: OpenAgentsEngine
    readonly uiBridge?: AgentQDesktopUiBridge | null | undefined
    readonly inferControl?: ProgrammaticControlHttpSurface["inferControl"]
    readonly antigravityDelegate?: AntigravityDelegateManager | null | undefined
    readonly claudeDelegate?: ClaudeDelegateManager | null | undefined
    readonly sovereignOrchestrator?: QSovereignDelegateOrchestrator | null | undefined
    readonly loopbackProxy?: LoopbackProviderProxyHandle | undefined
    readonly tbenchCoordinator?: TBenchPracticeCoordinator | undefined
    readonly tbenchCatalogOptions?: TBenchCatalogOptions | undefined
    readonly onTBenchCatalogUpdated?:
      | ((tasks: ReadonlyArray<ComposerTBenchTaskOption>) => void)
      | undefined
  }) {
    this.engine = opts.engine
    this.uiBridge = opts.uiBridge ?? null
    this.inferControl = opts.inferControl
    this.antigravityDelegate = opts.antigravityDelegate ?? null
    this.claudeDelegate = opts.claudeDelegate ?? null

    if (this.antigravityDelegate) {
      this.engine.registerExternalSubagentAdapter(this.antigravityDelegate)
    }
    if (this.claudeDelegate) {
      this.engine.registerExternalSubagentAdapter(this.claudeDelegate)
    }

    if (opts.sovereignOrchestrator !== undefined) {
      this.sovereignOrchestrator = opts.sovereignOrchestrator
    } else if (this.antigravityDelegate || this.claudeDelegate) {
      this.sovereignOrchestrator = new QSovereignDelegateOrchestrator({
        classEExecutor: new QClassEModuleRegistry(),
        ...(opts.loopbackProxy ? { proxy: opts.loopbackProxy } : {}),
        isDelegateConnected: (target) => {
          if (target === "antigravity") {
            return Boolean(this.antigravityDelegate?.getConfig().enabled)
          }
          return Boolean(this.claudeDelegate?.getConfig().enabled)
        },
        resolveDelegateAuthMode: (target) => {
          if (target === "antigravity") {
            return this.antigravityDelegate?.getConfig().authMode === "api_key"
              ? "api_key"
              : "oauth"
          }
          return this.claudeDelegate?.getConfig().authMode === "api_key"
            ? "api_key"
            : "cli_login"
        },
        runDelegateTurn: async (turnIn) => {
          if (turnIn.target === "antigravity") {
            if (!this.antigravityDelegate) {
              throw new Error("Antigravity delegate manager is not mounted.")
            }
            const out = await this.antigravityDelegate.runTask({
              parentSessionId: turnIn.parentSessionId,
              conversationId: turnIn.parentSessionId,
              cwd: turnIn.cwd,
              description: turnIn.description,
              prompt: turnIn.prompt,
              executionMode: turnIn.mode === "read_only" ? "plan" : "auto",
              worktree: false,
              autoApproveConfinedWorktree:
                turnIn.mode === "worktree_patch" || turnIn.mode === "read_only",
              readOnlyConfinement: turnIn.mode === "read_only",
              ...(turnIn.existingSubagentId ? { sessionId: turnIn.existingSubagentId } : {}),
              ...(turnIn.model ? { model: turnIn.model } : {}),
              ...(turnIn.effort ? { effort: turnIn.effort } : {}),
              systemPromptAppend: turnIn.systemBriefXml,
              envOverrides: turnIn.sanitizedEnv
            })
            if (!out.ok) {
              throw new Error(out.errorText || `Antigravity run ended with status ${out.status}`)
            }
            return {
              subagentId: out.subagentId,
              providerSessionId: out.agySessionId,
              model: turnIn.model ?? (this.antigravityDelegate.getConfig().model || null),
              summaryText: out.reply || "(Antigravity completed with empty text reply)",
              costUsd: 0
            }
          }

          if (!this.claudeDelegate) {
            throw new Error("Claude delegate manager is not mounted.")
          }
          const out = await this.claudeDelegate.runTask({
            parentSessionId: turnIn.parentSessionId,
            conversationId: turnIn.parentSessionId,
            cwd: turnIn.cwd,
            description: turnIn.description,
            prompt: turnIn.prompt,
            permissionMode: turnIn.mode === "read_only" ? "plan" : "acceptEdits",
            worktree: false,
            autoApproveConfinedWorktree:
              turnIn.mode === "worktree_patch" || turnIn.mode === "read_only",
            ...(turnIn.existingSubagentId ? { sessionId: turnIn.existingSubagentId } : {}),
            ...(turnIn.model ? { model: turnIn.model } : {}),
            ...(turnIn.effort ? { effort: turnIn.effort } : {}),
            ...(turnIn.maxBudgetUsd !== undefined ? { maxBudgetUsd: turnIn.maxBudgetUsd } : {}),
            systemPromptAppend: turnIn.systemBriefXml,
            envOverrides: turnIn.sanitizedEnv
          })
          if (!out.ok) {
            throw new Error(out.errorText || `Claude run ended with status ${out.status}`)
          }
          return {
            subagentId: out.subagentId,
            providerSessionId: out.claudeSessionId,
            model: turnIn.model ?? (this.claudeDelegate.getConfig().model || null),
            summaryText: out.reply || "(Claude completed with empty text reply)",
            ...(out.costUsd !== undefined ? { costUsd: out.costUsd } : {})
          }
        }
      })
    } else {
      this.sovereignOrchestrator = null
    }

    if (this.sovereignOrchestrator) {
      this.engine.setSovereignDelegateOrchestrator(this.sovereignOrchestrator)
      this.engine.setEnabledExternalDelegatesGetter(() => this.listEnabledDelegateTargets())
    }
    this.tbench =
      opts.tbenchCoordinator ??
      new TBenchPracticeCoordinator({
        engine: this.engine,
        emitEvent: (ev) => this.engine.emitEngineEvent(ev),
        onEnsureAgentQSelected: () => {
          if (this.uiBridge) {
            this.uiBridge.setSelectedModel(AGENT_Q_MODEL_OPTION_ID)
          } else {
            this.engine.setModel(AGENT_Q_MODEL_OPTION_ID)
          }
        },
        onCatalogUpdated: opts.onTBenchCatalogUpdated,
        catalogOptions: opts.tbenchCatalogOptions
      })
    this.unsubscribeEngine = this.engine.addEventListener((event) => {
      this.onEngineEvent(event)
    })
  }

  dispose(): void {
    this.unsubscribeEngine()
    void this.tbench.disposeAll().catch(() => undefined)
    for (const list of this.waiters.values()) {
      for (const w of list) {
        if (w.timer) clearTimeout(w.timer)
      }
    }
    this.waiters.clear()
    this.sessionSubscribers.clear()
    this.globalSubscribers.clear()
  }

  subscribeSessionEvents(
    conversationId: string,
    listener: (ev: AgentQStreamEvent) => void
  ): () => void {
    const id = conversationId.trim()
    let set = this.sessionSubscribers.get(id)
    if (!set) {
      set = new Set()
      this.sessionSubscribers.set(id, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) {
        this.sessionSubscribers.delete(id)
      }
    }
  }

  subscribeAllEvents(listener: (ev: AgentQStreamEvent) => void): () => void {
    this.globalSubscribers.add(listener)
    return () => {
      this.globalSubscribers.delete(listener)
    }
  }

  private emitStreamEvent(ev: AgentQStreamEvent): void {
    const subs = this.sessionSubscribers.get(ev.conversationId)
    if (subs) {
      for (const fn of subs) {
        try {
          fn(ev)
        } catch {
          // ignore subscriber error
        }
      }
    }
    for (const fn of this.globalSubscribers) {
      try {
        fn(ev)
      } catch {
        // ignore subscriber error
      }
    }
  }

  private ensureSessionRecord(input: {
    readonly id: string
    readonly origin: "ui" | "programmatic"
    readonly model?: string | undefined
    readonly cwd?: string | undefined
    readonly title?: string | undefined
  }): MutableSessionRecord {
    const cleanId = input.id.trim() || `qconv_${randomUUID().slice(0, 12)}`
    let rec = this.sessions.get(cleanId)
    const now = Date.now()
    if (!rec) {
      rec = {
        id: cleanId,
        sessionId: this.engine.resolveSessionIdForConversation(cleanId),
        origin: input.origin,
        model: input.model?.trim() || this.getSelectedModel(),
        cwd: input.cwd?.trim() || this.getActiveCwd(),
        title: input.title?.trim() || `Agent Q ${cleanId.slice(0, 8)}`,
        status: "idle",
        createdAtMs: now,
        updatedAtMs: now,
        messages: [],
        pendingPermissions: new Map(),
        pendingQuestions: new Map(),
        activeAssistantDraft: null
      }
      this.sessions.set(cleanId, rec)
    } else {
      if (input.model?.trim()) rec.model = input.model.trim()
      if (input.cwd?.trim()) rec.cwd = input.cwd.trim()
      if (input.title?.trim()) rec.title = input.title.trim()
      const resolvedSid = this.engine.resolveSessionIdForConversation(cleanId)
      if (resolvedSid) rec.sessionId = resolvedSid
    }
    return rec
  }

  /**
   * Called by Desktop's IPC message router when a user submits or steers a turn in the UI,
   * making UI-initiated Agent Q sessions 100% visible, streamable, and steerable programmatically.
   */
  recordUiSubmission(input: {
    readonly conversationId: string
    readonly text: string
    readonly model?: string | undefined
    readonly mode?: "submit" | "steer" | undefined
  }): void {
    const convId =
      input.conversationId.trim() ||
      this.engine.getActiveConversationId() ||
      "__desktop_default__"
    const safeText = redactCloudTunnelInvitesInText(input.text)
    const rec = this.ensureSessionRecord({
      id: convId,
      origin: "ui",
      model: input.model ?? this.getSelectedModel(),
      cwd: this.getActiveCwd(),
      title: deriveSessionTitle(safeText, `Chat ${convId.slice(0, 8)}`)
    })
    const now = Date.now()
    rec.messages.push({
      index: rec.messages.length,
      role: "user",
      text: safeText,
      activities: [],
      createdAtMs: now,
      source: input.mode === "steer" ? "steer" : "ui"
    })
    rec.status = "running"
    rec.updatedAtMs = now
    this.emitStreamEvent({
      type: "user_message",
      conversationId: rec.id,
      text: safeText,
      source: input.mode === "steer" ? "steer" : "ui",
      atMs: now
    })
  }

  private getSelectedModel(): string {
    return this.uiBridge?.getSelectedModel() ?? this.engine.getModel()
  }

  private getActiveCwd(): string {
    return this.uiBridge?.getActiveCwd() ?? this.engine.getCwd()
  }

  getStatus(): AgentQControlStatus {
    const diag = this.engine.getDiagnostics()
    const extra = this.uiBridge?.getExtraStatus ? this.uiBridge.getExtraStatus() : undefined
    const mode: "local" | "cloud" =
      extra?.["mode"] === "cloud" ||
      extra?.["runtimeTrack"] === "pro" ||
      extra?.["localOnlyMode"] === false
        ? "cloud"
        : "local"
    return {
      ok: true,
      pid: process.pid,
      hostMode: this.uiBridge ? "desktop" : "headless",
      mode,
      activeCwd: this.getActiveCwd(),
      selectedModel: this.getSelectedModel(),
      activeConversationId: diag.activeConversationId,
      activeSessionId: diag.activeSessionId ? String(diag.activeSessionId) : null,
      turnActive: diag.turnActive,
      sessionCount: this.sessions.size,
      engineDiagnostics: diag,
      harness: this.engine.getHarnessDiagnostics(),
      ...(extra ? { extra } : {})
    }
  }

  async listModels(): Promise<ReadonlyArray<Record<string, unknown>>> {
    if (this.uiBridge?.listModels) {
      return await this.uiBridge.listModels()
    }
    return [
      {
        id: AGENT_Q_MODEL_OPTION_ID,
        object: "model",
        name: AGENT_Q_DISPLAY_NAME,
        providerId: "agent-q",
        contextLimit: AGENT_Q_CONTEXT_TOKENS,
        outputLimit: AGENT_Q_OUTPUT_TOKENS,
        local: true,
        ready: true,
        costUsd: 0
      }
    ]
  }

  async uiControl(cmd: AgentQUiControlCommand): Promise<Record<string, unknown>> {
    switch (cmd.action) {
      case "select_model": {
        // Agent Q only mode (#14457): always coerce model selection to Agent Q.
        const model = AGENT_Q_MODEL_OPTION_ID
        if (this.uiBridge) {
          this.uiBridge.setSelectedModel(model)
        } else {
          this.engine.setModel(model)
        }
        return { ok: true, selectedModel: this.getSelectedModel() }
      }
      case "select_conversation": {
        const conversationId = cmd.conversationId.trim()
        this.engine.setConversation(conversationId)
        this.uiBridge?.selectConversationInUi(conversationId)
        return { ok: true, activeConversationId: conversationId }
      }
      case "set_cwd": {
        const nextCwd = cmd.cwd.trim()
        const applied = this.uiBridge
          ? await this.uiBridge.setActiveCwd(nextCwd)
          : this.engine.setCwd(nextCwd)
        return { ok: Boolean(applied), activeCwd: this.getActiveCwd() }
      }
      case "set_inference_target": {
        const target = cmd.target.trim() || "local"
        const routing = this.uiBridge?.setInferenceTarget
          ? await this.uiBridge.setInferenceTarget(target, cmd.conversationId)
          : this.getRoutingSnapshot(cmd.conversationId)
        return { ok: true, routing }
      }
      case "set_execution_target": {
        const target = cmd.target.trim() || "local"
        const routing = this.uiBridge?.setExecutionTarget
          ? await this.uiBridge.setExecutionTarget(target, cmd.cwd, cmd.conversationId)
          : this.getRoutingSnapshot(cmd.conversationId)
        return { ok: true, routing }
      }
      case "new_chat": {
        this.engine.setConversation("")
        this.uiBridge?.startNewChatInUi?.()
        return { ok: true }
      }
      case "focus_window": {
        this.uiBridge?.focusWindow?.()
        return { ok: true }
      }
    }
  }

  getRoutingSnapshot(conversationId?: string): AgentQRoutingSnapshot {
    if (this.uiBridge?.getRoutingSnapshot) {
      return this.uiBridge.getRoutingSnapshot(conversationId)
    }
    const remoteExec = this.engine.getConversationRemoteExecution(conversationId)
    return {
      inferenceTarget: "local",
      executionTarget: remoteExec?.hostId ?? "local",
      executionCwd: remoteExec?.cwd ?? this.getActiveCwd(),
      secretEgressPolicy: "scrub_secrets",
      failoverPolicy: "ask",
      shareInferenceOverTailnet: false,
      idleUnloadMin: 15
    }
  }

  async listConnectedHosts(opts?: {
    readonly force?: boolean | undefined
  }): Promise<ReadonlyArray<AgentQConnectedHostSummary>> {
    if (this.uiBridge?.listConnectedHosts) {
      return await this.uiBridge.listConnectedHosts(opts)
    }
    const discovered = await discoverConnectedInferenceHosts({ probeTimeoutMs: 1_500 }).catch(() => [])
    return discovered.map((h) => ({
      hostId: h.hostId,
      hostLabel: h.hostLabel,
      hostname: h.hostname,
      os: h.os,
      source: h.source,
      baseUrl: h.baseUrl,
      ...(h.tailnetIpv4 ? { tailnetIpv4: h.tailnetIpv4 } : {}),
      directP2p: h.directP2p,
      ...(h.rttMs !== undefined ? { rttMs: h.rttMs } : {}),
      online: h.online,
      state: h.state,
      backend: h.backend,
      ...(h.gpuName ? { gpuName: h.gpuName } : {}),
      ...(h.vramTotalGb !== undefined ? { vramTotalGb: h.vramTotalGb } : {}),
      ...(h.vramFreeGb !== undefined ? { vramFreeGb: h.vramFreeGb } : {}),
      activeModelId: h.activeModelId,
      contextTokens: h.contextTokens,
      mtpReady: h.mtpReady,
      visionReady: h.visionReady,
      ...(h.measuredTokPerSec !== undefined ? { measuredTokPerSec: h.measuredTokPerSec } : {}),
      queueDepth: h.queueDepth
    }))
  }

  async qualifyInferenceHost(hostIdOrUrl?: string): Promise<Record<string, unknown>> {
    if (this.uiBridge?.qualifyInferenceHost) {
      return await this.uiBridge.qualifyInferenceHost(hostIdOrUrl)
    }
    return {
      ok: false,
      error: "Host qualification requires an active Desktop AgentQSplitRouter bridge."
    }
  }

  createSession(opts?: {
    readonly id?: string | undefined
    readonly model?: string | undefined
    readonly cwd?: string | undefined
    readonly title?: string | undefined
    readonly syncUi?: boolean | undefined
  }): AgentQSessionSummary {
    const id = opts?.id?.trim() || `qconv_${randomUUID().slice(0, 12)}`
    const rec = this.ensureSessionRecord({
      id,
      origin: "programmatic",
      model: opts?.model || AGENT_Q_MODEL_OPTION_ID,
      cwd: opts?.cwd || this.getActiveCwd(),
      title: opts?.title || `Agent Q ${id.slice(0, 8)}`
    })
    if (opts?.syncUi === true && this.uiBridge) {
      this.uiBridge.setSelectedModel(rec.model)
      this.uiBridge.selectConversationInUi(rec.id)
    }
    return this.toSummary(rec)
  }

  listSessions(): ReadonlyArray<AgentQSessionSummary> {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .map((r) => this.toSummary(r))
  }

  getSession(conversationOrSessionId: string): AgentQSessionDetail | null {
    const clean = conversationOrSessionId.trim()
    let rec = this.sessions.get(clean)
    if (!rec) {
      for (const candidate of this.sessions.values()) {
        if (candidate.sessionId === clean) {
          rec = candidate
          break
        }
      }
    }
    if (!rec) return null
    const ledgerSnap = this.engine.getAgentQSymbolicLedger(rec.id)
    if (ledgerSnap.sessionId) rec.sessionId = ledgerSnap.sessionId
    return {
      ...this.toSummary(rec),
      messages: [...rec.messages],
      pendingPermissions: Array.from(rec.pendingPermissions.values()),
      pendingQuestions: Array.from(rec.pendingQuestions.values()),
      ledger: ledgerSnap.ledger,
      epochLedgerXml: ledgerSnap.epochLedgerXml
    }
  }

  getLedger(conversationOrSessionId?: string) {
    const target =
      conversationOrSessionId?.trim() ||
      this.engine.getActiveConversationId() ||
      Array.from(this.sessions.keys()).pop() ||
      ""
    return this.engine.getAgentQSymbolicLedger(target || undefined)
  }

  synthesizeInteraction(input: {
    readonly conversationOrSessionId?: string | undefined
    readonly guidance?: string | undefined
    readonly channel?: InteractionDeliveryChannel | undefined
    readonly sessionTainted?: boolean | undefined
    readonly confirmTaintedSend?: boolean | undefined
  }): SynthesizedAgentQInteractionResult & {
    readonly sessionId: string | null
    readonly conversationId: string | null
  } {
    const detail = input.conversationOrSessionId
      ? this.getSession(input.conversationOrSessionId)
      : null
    const ledgerSnap = this.getLedger(input.conversationOrSessionId)
    const lastAssistantMsg = detail
      ? [...detail.messages].reverse().find((m) => m.role === "assistant" && m.text.trim().length > 0)
      : undefined
    const synthesized = synthesizeAgentQSessionInteraction({
      ledger: ledgerSnap.ledger,
      ...(detail?.title ? { sessionTitle: detail.title } : {}),
      ...(input.guidance !== undefined ? { guidance: input.guidance } : {}),
      ...(lastAssistantMsg?.text ? { recentQuestionText: lastAssistantMsg.text } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.sessionTainted !== undefined ? { sessionTainted: input.sessionTainted } : {}),
      ...(input.confirmTaintedSend !== undefined
        ? { confirmTaintedSend: input.confirmTaintedSend }
        : {})
    })
    return {
      ...synthesized,
      sessionId: ledgerSnap.sessionId,
      conversationId: detail?.id ?? ledgerSnap.conversationId
    }
  }

  async resolveInteraction(input: {
    readonly conversationOrSessionId: string
    readonly interaction: {
      readonly interactionId: string
      readonly title: string
      readonly prompt: string
      readonly choices: ReadonlyArray<InteractionChoice>
    }
    readonly resolution: {
      readonly channel: InteractionDeliveryChannel
      readonly respondentLabel: string
      readonly choiceId?: string | undefined
      readonly choiceLabel?: string | undefined
      readonly freeformText?: string | undefined
    }
    readonly resumeNow?: boolean | undefined
    readonly syncUi?: boolean | undefined
  }) {
    const detail = this.getSession(input.conversationOrSessionId)
    const convId = detail?.id ?? input.conversationOrSessionId.trim()
    const applied = this.engine.resolveAgentQSymbolicInteraction({
      conversationOrSessionId: convId,
      interaction: input.interaction,
      resolution: input.resolution
    })

    let resumed = false
    let turnResult: AgentQTurnResult | null = null
    if (input.resumeNow === true) {
      const rec = this.sessions.get(convId)
      if (rec?.status === "running") {
        const steered = await this.steer({
          conversationId: convId,
          message: applied.resumePrompt,
          ...(input.syncUi !== undefined ? { syncUi: input.syncUi } : {})
        })
        resumed = steered.ok
      } else {
        turnResult = await this.runTurn({
          conversationId: convId,
          prompt: applied.resumePrompt,
          ...(input.syncUi !== undefined ? { syncUi: input.syncUi } : {})
        })
        resumed = turnResult.ok
      }
    }

    return {
      ok: true as const,
      ...applied,
      resumed,
      ...(turnResult ? { turn: turnResult } : {})
    }
  }

  private toSummary(rec: MutableSessionRecord): AgentQSessionSummary {
    const resolvedSid = this.engine.resolveSessionIdForConversation(rec.id)
    if (resolvedSid) rec.sessionId = resolvedSid
    return {
      id: rec.id,
      sessionId: rec.sessionId,
      origin: rec.origin,
      model: rec.model,
      cwd: rec.cwd,
      title: rec.title,
      status: rec.status,
      messageCount: rec.messages.length,
      createdAtMs: rec.createdAtMs,
      updatedAtMs: rec.updatedAtMs
    }
  }

  async runTurn(req: AgentQTurnRequest): Promise<AgentQTurnResult> {
    const prompt = req.prompt.trim()
    if (prompt.length === 0) {
      throw new Error("Agent Q prompt must be non-empty.")
    }
    const model = req.model?.trim() || AGENT_Q_MODEL_OPTION_ID
    const convId = req.conversationId?.trim() || `qconv_${randomUUID().slice(0, 12)}`
    const cwd = req.cwd?.trim() ? path.resolve(req.cwd.trim()) : this.getActiveCwd()
    const syncUi = req.syncUi ?? Boolean(this.uiBridge)
    const rec = this.ensureSessionRecord({
      id: convId,
      origin: "programmatic",
      model,
      cwd,
      title: req.title?.trim() || deriveSessionTitle(prompt, `Agent Q ${convId.slice(0, 8)}`)
    })

    const startedAtMs = Date.now()
    rec.messages.push({
      index: rec.messages.length,
      role: "user",
      text: prompt,
      activities: [],
      createdAtMs: startedAtMs,
      source: "programmatic"
    })
    rec.status = "running"
    rec.updatedAtMs = startedAtMs
    rec.activeAssistantDraft = {
      startedAtMs,
      reply: "",
      thought: "",
      activities: []
    }

    const unsub = req.onEvent ? this.subscribeSessionEvents(convId, req.onEvent) : null

    try {
      if (req.inferenceHost && this.uiBridge?.setInferenceTarget) {
        await this.uiBridge.setInferenceTarget(req.inferenceHost, convId)
      }
      if (req.executionHost && this.uiBridge?.setExecutionTarget) {
        await this.uiBridge.setExecutionTarget(req.executionHost, req.executionCwd ?? cwd, convId)
      }
      if (this.uiBridge) {
        if (syncUi) {
          this.uiBridge.setSelectedModel(model)
          if (cwd !== this.uiBridge.getActiveCwd()) {
            await this.uiBridge.setActiveCwd(cwd)
          }
        }
        this.uiBridge.notifyProgrammaticPromptToUi({
          conversationId: convId,
          text: prompt,
          model,
          title: rec.title,
          focusConversation: syncUi
        })
      }

      this.emitStreamEvent({
        type: "session_bound",
        conversationId: convId,
        sessionId: rec.sessionId,
        model,
        cwd,
        syncUi,
        atMs: startedAtMs
      })
      this.emitStreamEvent({
        type: "user_message",
        conversationId: convId,
        text: prompt,
        source: "programmatic",
        atMs: startedAtMs
      })

      const completionPromise = new Promise<AgentQTurnResult>((resolve) => {
        const waiter: ActiveTurnWaiter = {
          conversationId: convId,
          startedAtMs,
          resolve,
          timer: null
        }
        if (req.timeoutMs && req.timeoutMs > 0) {
          waiter.timer = setTimeout(() => {
            this.removeWaiter(convId, waiter)
            void this.engine.interrupt(convId).catch(() => undefined)
            const ledgerSnap = this.engine.getAgentQSymbolicLedger(convId)
            const draft = rec.activeAssistantDraft
            rec.activeAssistantDraft = null
            rec.status = "stopped"
            rec.updatedAtMs = Date.now()
            resolve({
              ok: false,
              ending: "timed_out",
              conversationId: convId,
              sessionId: ledgerSnap.sessionId ?? rec.sessionId,
              model,
              cwd,
              reply: draft?.reply ?? "",
              thought: draft?.thought ?? "",
              activities: draft ? [...draft.activities] : [],
              errorText: `Turn timed out after ${req.timeoutMs}ms`,
              ledger: ledgerSnap.ledger,
              epochLedgerXml: ledgerSnap.epochLedgerXml,
              diagnostics: this.engine.getHarnessDiagnostics(),
              durationMs: Math.max(1, Date.now() - startedAtMs)
            })
          }, req.timeoutMs)
          waiter.timer.unref?.()
        }
        const list = this.waiters.get(convId) ?? []
        list.push(waiter)
        this.waiters.set(convId, list)
      })

      const tbenchCmd = parseTBenchSlashCommand(prompt)
      const delegateCmd = tbenchCmd ? null : parseComposerDelegateCommand(prompt)
      if (tbenchCmd) {
        void this.tbench
          .executeSlashCommand({
            commandText: prompt,
            conversationId: convId
          })
          .catch((err: unknown) => {
            this.finalizeTurn(convId, {
              ending: "error",
              text: err instanceof Error ? err.message : String(err)
            })
          })
      } else if (delegateCmd?.kind === "direct") {
        void this.delegate({
          conversationId: convId,
          target: delegateCmd.delegateId,
          prompt: delegateCmd.task,
          mode: delegateCmd.worktree === false ? "in_place" : "worktree_patch",
          ...(delegateCmd.model ? { model: delegateCmd.model } : {}),
          cwd: req.cwd?.trim() ? cwd : rec.cwd,
          syncUi: false
        })
          .then((delOut) => {
            this.finalizeTurn(convId, {
              ending: delOut.ok ? "finished" : "error",
              text: delOut.summaryText
            })
          })
          .catch((err: unknown) => {
            this.finalizeTurn(convId, {
              ending: "error",
              text: err instanceof Error ? err.message : String(err)
            })
          })
      } else {
        const boundContainer = this.engine.getConversationContainer(convId)
        const effectiveCwd = req.cwd?.trim() ? cwd : (boundContainer?.hostMirrorDir ?? cwd)
        const enabledTargets = this.listEnabledDelegateTargets()
        const effectivePrompt =
          delegateCmd?.kind === "inline_mention" &&
          enabledTargets.includes(delegateCmd.delegateId)
            ? `<delegation_hint>The user mentioned @${delegateCmd.delegateId === "antigravity" ? "agy" : "claude"} in this prompt. Invoke \`delegate_agent\` with \`target: "${delegateCmd.delegateId}"\` and \`mode: "worktree_patch"\` for the delegated subtask.</delegation_hint>\n\n${prompt}`
            : prompt
        void this.engine
          .sendPrompt(effectivePrompt, {
            conversationId: convId,
            model,
            cwd: effectiveCwd,
            ...(req.bypassFastPath === true ? { bypassFastPath: true } : {})
          })
          .catch((err: unknown) => {
            this.finalizeTurn(convId, {
              ending: "error",
              text: err instanceof Error ? err.message : String(err)
            })
          })
      }

      return await completionPromise
    } finally {
      unsub?.()
    }
  }

  async steer(input: {
    readonly conversationId?: string | undefined
    readonly message: string
    readonly model?: string | undefined
    readonly syncUi?: boolean | undefined
  }): Promise<{ readonly ok: boolean; readonly conversationId: string }> {
    const text = input.message.trim()
    if (!text) return { ok: false, conversationId: "" }
    const convId =
      input.conversationId?.trim() ||
      this.engine.getActiveConversationId() ||
      Array.from(this.sessions.keys()).pop() ||
      `qconv_${randomUUID().slice(0, 12)}`
    const model = input.model?.trim() || AGENT_Q_MODEL_OPTION_ID
    const rec = this.ensureSessionRecord({
      id: convId,
      origin: "programmatic",
      model
    })
    const now = Date.now()
    rec.messages.push({
      index: rec.messages.length,
      role: "user",
      text,
      activities: [],
      createdAtMs: now,
      source: "steer"
    })
    rec.status = "running"
    rec.updatedAtMs = now
    if (input.syncUi !== false && this.uiBridge) {
      this.uiBridge.notifyProgrammaticPromptToUi({
        conversationId: convId,
        text,
        model,
        title: rec.title,
        focusConversation: true
      })
    }
    this.emitStreamEvent({
      type: "user_message",
      conversationId: convId,
      text,
      source: "steer",
      atMs: now
    })
    await this.engine.steer(text, { conversationId: convId, model })
    return { ok: true, conversationId: convId }
  }

  async interrupt(conversationId?: string): Promise<{ readonly ok: true; readonly conversationId: string }> {
    const convId = conversationId?.trim() || this.engine.getActiveConversationId()
    await this.engine.interrupt(convId || undefined)
    if (convId) {
      const rec = this.sessions.get(convId)
      if (rec && rec.status === "running") {
        rec.status = "stopped"
        rec.updatedAtMs = Date.now()
      }
    }
    return { ok: true, conversationId: convId }
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    return await this.engine.replyPermission(requestId, decision, sessionId, message)
  }

  async replyQuestion(
    formId: string,
    answer: Record<string, string | number | boolean | ReadonlyArray<string>>,
    sessionId?: string
  ): Promise<boolean> {
    return await this.engine.replyQuestion(formId, answer, sessionId)
  }

  private removeWaiter(conversationId: string, waiter: ActiveTurnWaiter): void {
    const list = this.waiters.get(conversationId)
    if (!list) return
    const idx = list.indexOf(waiter)
    if (idx >= 0) list.splice(idx, 1)
    if (list.length === 0) this.waiters.delete(conversationId)
  }

  private resolveConversationKeyForEvent(event: OpenAgentsEngineEvent): string {
    if ("conversationId" in event && typeof event.conversationId === "string" && event.conversationId.trim()) {
      return event.conversationId.trim()
    }
    if ("sessionId" in event && typeof event.sessionId === "string" && event.sessionId.trim()) {
      for (const rec of this.sessions.values()) {
        if (rec.sessionId === event.sessionId.trim()) return rec.id
      }
    }
    return this.engine.getActiveConversationId() || "__desktop_default__"
  }

  private onEngineEvent(event: OpenAgentsEngineEvent): void {
    if (event.kind === "ready") return
    const convId = this.resolveConversationKeyForEvent(event)
    const now = Date.now()
    const rec = this.ensureSessionRecord({
      id: convId,
      origin: "ui"
    })
    rec.updatedAtMs = now
    if ("sessionId" in event && typeof event.sessionId === "string" && event.sessionId.trim()) {
      rec.sessionId = event.sessionId.trim()
    }

    if (event.kind === "turn_started") {
      rec.status = "running"
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = {
          startedAtMs: now,
          reply: "",
          thought: "",
          activities: []
        }
      }
    } else if (event.kind === "thought") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.thought += event.text
    } else if (event.kind === "reply") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.reply += event.text
    } else if (event.kind === "view") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.activities.push({
        kind: "view",
        summary: `Read ${event.path}`,
        path: event.path,
        atMs: now
      })
    } else if (event.kind === "command") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.activities.push({
        kind: "command",
        summary: event.command,
        command: event.command,
        exit: event.exit,
        output: event.output.slice(0, 2000),
        atMs: now
      })
    } else if (event.kind === "ask") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.activities.push({
        kind: "ask",
        summary: event.command,
        command: event.command,
        atMs: now
      })
    } else if (event.kind === "subagent_spawned") {
      if (!rec.activeAssistantDraft) {
        rec.activeAssistantDraft = { startedAtMs: now, reply: "", thought: "", activities: [] }
      }
      rec.activeAssistantDraft.activities.push({
        kind: "subagent",
        summary: `${event.agent}: ${event.description}`,
        atMs: now
      })
    } else if (event.kind === "permission_asked") {
      rec.pendingPermissions.set(event.id, event)
    } else if (event.kind === "permission_replied") {
      rec.pendingPermissions.delete(event.id)
    } else if (event.kind === "question_asked") {
      rec.pendingQuestions.set(event.id, event)
    } else if (event.kind === "question_resolved") {
      rec.pendingQuestions.delete(event.id)
    }

    this.emitStreamEvent({
      type: "engine_event",
      conversationId: convId,
      event,
      atMs: now
    })

    if (event.kind === "ended") {
      this.finalizeTurn(convId, {
        ending: event.ending,
        text: event.text,
        stats: event.stats
      })
    }
  }

  private finalizeTurn(
    convId: string,
    ended: {
      readonly ending: string
      readonly text: string
      readonly stats?: EngineTurnStats | undefined
    }
  ): void {
    const rec = this.ensureSessionRecord({ id: convId, origin: "programmatic" })
    const now = Date.now()
    const draft = rec.activeAssistantDraft
    rec.activeAssistantDraft = null
    rec.pendingPermissions.clear()
    rec.pendingQuestions.clear()

    const isError =
      ended.ending === "error" ||
      ended.ending === "failed" ||
      ended.ending === "auth_required" ||
      ended.ending === "usage_limit"
    const isStopped = ended.ending === "interrupted" || ended.ending === "cancelled"
    rec.status = isError ? "failed" : isStopped ? "stopped" : "completed"
    rec.updatedAtMs = now

    const reply = (draft?.reply && draft.reply.length > 0 ? draft.reply : isError ? "" : ended.text).trim()
    const errorText = isError ? ended.text : ""
    const durationMs = Math.max(1, now - (draft?.startedAtMs ?? now))
    const activities = draft ? [...draft.activities] : []
    const thought = draft?.thought ?? ""

    rec.messages.push({
      index: rec.messages.length,
      role: "assistant",
      text: reply,
      ...(thought.length > 0 ? { thought } : {}),
      activities,
      ...(errorText.length > 0 ? { errorText } : {}),
      ending: ended.ending,
      ...(ended.stats ? { stats: ended.stats } : {}),
      createdAtMs: now,
      durationMs,
      source: rec.origin
    })

    const ledgerSnap = this.engine.getAgentQSymbolicLedger(convId)
    if (ledgerSnap.sessionId) rec.sessionId = ledgerSnap.sessionId

    const result: AgentQTurnResult = {
      ok: !isError && !isStopped,
      ending: ended.ending,
      conversationId: convId,
      sessionId: ledgerSnap.sessionId ?? rec.sessionId,
      model: rec.model,
      cwd: rec.cwd,
      reply,
      thought,
      activities,
      errorText,
      ...(ended.stats ? { stats: ended.stats } : {}),
      ...(ended.stats?.fastPath ? { fastPath: ended.stats.fastPath } : {}),
      ledger: ledgerSnap.ledger,
      epochLedgerXml: ledgerSnap.epochLedgerXml,
      diagnostics: this.engine.getHarnessDiagnostics(),
      durationMs
    }

    this.emitStreamEvent({
      type: "turn_completed",
      conversationId: convId,
      result,
      atMs: now
    })

    const list = this.waiters.get(convId)
    if (list && list.length > 0) {
      const waiter = list.shift()!
      if (list.length === 0) this.waiters.delete(convId)
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.resolve(result)
    }
  }

  listEnabledDelegateTargets(): ReadonlyArray<QExternalCodingDelegateTarget> {
    const out: Array<QExternalCodingDelegateTarget> = []
    if (this.antigravityDelegate?.getConfig().enabled) out.push("antigravity")
    if (this.claudeDelegate?.getConfig().enabled) out.push("claude")
    return out
  }

  listFastPathRules() { return listFastPathRulesForEngine(this.engine) }
  registerFastPathRule(rawRule: unknown) { return registerFastPathRuleForEngine(this.engine, rawRule) }
  updateFastPathRule(
    id: string,
    patch: { readonly mode?: "disabled" | "shadow" | "active" | undefined; readonly priority?: number | undefined }
  ) { return updateFastPathRuleForEngine(this.engine, id, patch) }
  removeFastPathRule(id: string) { return removeFastPathRuleForEngine(this.engine, id) }
  testFastPathPrompt(input: {
    readonly prompt: string
    readonly cwd?: string | undefined
    readonly conversationId?: string | undefined
    readonly hasActiveSubgoals?: boolean | undefined
    readonly evalOrTbenchProfile?: boolean | undefined
  }) { return testFastPathPromptForEngine(this.engine, this.getActiveCwd(), input) }
  getFastPathTelemetry() { return getFastPathTelemetryForEngine(this.engine) }
  verifyFastPathRules() { return verifyFastPathRulesForEngine(this.engine) }
  mineFastPathCandidates(opts?: { readonly minTtftMs?: number | undefined; readonly minCount?: number | undefined }) {
    return mineFastPathCandidatesForEngine(this.engine, this.sessions.values(), opts)
  }

  async getDelegatesStatus(): Promise<AgentQExternalDelegatesStatus> {
    const [agyStatus, claudeStatus] = await Promise.all([
      this.antigravityDelegate ? this.antigravityDelegate.probe() : Promise.resolve(null),
      this.claudeDelegate ? this.claudeDelegate.probe() : Promise.resolve(null)
    ])
    return {
      ok: true,
      enabledTargets: this.listEnabledDelegateTargets(),
      antigravity:
        agyStatus && this.antigravityDelegate
          ? {
              ...agyStatus,
              warmPool: this.antigravityDelegate.getWarmPoolStats()
            }
          : agyStatus,
      claude: claudeStatus
    }
  }

  async delegate(req: AgentQExternalDelegateRequest): Promise<AgentQExternalDelegateResponse> {
    if (!this.sovereignOrchestrator) {
      throw new Error("Sovereign external delegation orchestrator is not configured on this runtime.")
    }
    const convId =
      req.conversationId?.trim() ||
      this.engine.getActiveConversationId() ||
      Array.from(this.sessions.keys()).pop() ||
      `qconv_${randomUUID().slice(0, 12)}`
    const rec = this.ensureSessionRecord({
      id: convId,
      origin: "programmatic",
      cwd: req.cwd
    })
    const effectiveCwd = req.cwd?.trim() ? path.resolve(req.cwd.trim()) : rec.cwd
    const ledgerSnap = this.engine.getAgentQSymbolicLedger(convId)
    const parentSid = ledgerSnap.sessionId ?? rec.sessionId ?? convId

    const orchestrated = await this.sovereignOrchestrator.delegate({
      parentSessionId: String(parentSid),
      target: req.target,
      prompt: req.prompt,
      ...(req.description ? { description: req.description } : {}),
      mode: req.mode ?? "worktree_patch",
      ...(req.verifyCommand ? { verifyCommand: req.verifyCommand } : {}),
      ...(req.sessionId ? { sessionHandleOrId: req.sessionId } : {}),
      ...(req.model ? { model: req.model } : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      ...(req.maxBudgetUsd !== undefined ? { maxBudgetUsd: req.maxBudgetUsd } : {}),
      repoRootCwd: effectiveCwd,
      ledger: ledgerSnap.ledger
    })

    const updatedLedger = this.engine.getAgentQSymbolicLedger(convId)
    const contextNote = [
      `<delegated_${req.target}_result handle="${orchestrated.receipt.handle}" landing="${orchestrated.receipt.patchLandingStatus}">`,
      `changed_files: ${orchestrated.receipt.changedFiles.join(", ") || "(none)"}`,
      `cost_usd: $${orchestrated.receipt.costUsd.toFixed(2)}`,
      orchestrated.summaryText,
      `</delegated_${req.target}_result>`
    ].join("\n")
    this.engine.queueConversationContextNote(convId, contextNote)

    return {
      ok: orchestrated.ok,
      conversationId: convId,
      summaryText: orchestrated.summaryText,
      unifiedDiffPreview: orchestrated.unifiedDiffPreview,
      verifyOutput: orchestrated.verifyOutput,
      receipt: orchestrated.receipt,
      ledger: updatedLedger.ledger
    }
  }

  /**
   * Handles authenticated `/v1/*` programmatic HTTP, SSE, and OpenAI-compatible requests.
   * Returns `true` if the route matched `/v1/*` and a response was written.
   */
  async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    return await dispatchProgrammaticHttpRequest(this, req, res)
  }

  /**
   * Web `Request -> Promise<Response | null>` entrypoint for unified `PsionicServer` /
   * `ServerFetch` transport (`Wave 4B` / `#14810`).
   */
  async handleWebRequest(request: Request): Promise<Response | null> {
    return await dispatchProgrammaticWebRequest(this, request)
  }
}
