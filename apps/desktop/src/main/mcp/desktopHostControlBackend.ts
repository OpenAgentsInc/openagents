// Firm reason: 6 (Electron main HostControlMcpBackend wiring git worktrees, diff comments, terminal output, cross-harness sessions, and paired-Mac RunLocalCommand #14345).
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsOsVmmClient,
  queryOpenAgentsOsStatus,
  type AgentQControlCoordinator,
  type AntigravityDelegateManager,
  type ClaudeDelegateManager,
  type HostControlMcpBackend,
  type HostControlSessionSummary,
  type HostControlWorkspaceSummary,
  type OpenAgentsEngine,
  type OpenAgentsOsBridgeOptions
} from "@openagentsinc/agent"
import type { DesktopAuthManager } from "../auth.ts"
import { createGitWorktree, getGitFileDiff, getGitReviewSnapshot, listGitWorktreesAndBranches } from "../ide/git.ts"
import type { DesktopTerminalManager } from "../ide/terminal.ts"
import { showBackgroundNotification } from "../native.ts"
import type { DesktopWindowBus } from "../windows/windowBus.ts"
import type { DesktopMcpAndReviewStore } from "./desktopMcpStore.ts"

const execFileAsync = promisify(execFile)

export interface DesktopHostControlBackendDeps {
  readonly getActiveCwd: () => string
  readonly getRecentCwds: () => ReadonlyArray<string>
  readonly authManager: DesktopAuthManager
  readonly mcpStore: DesktopMcpAndReviewStore
  readonly terminalManager: DesktopTerminalManager
  readonly windowBus: DesktopWindowBus
  readonly getNotificationsEnabled: () => boolean
  readonly getEngine: () => OpenAgentsEngine | null
  readonly getAgentQControl?: (() => AgentQControlCoordinator | null) | undefined
  readonly antigravityDelegate: AntigravityDelegateManager
  readonly claudeDelegate: ClaudeDelegateManager
  readonly confirmLocalCommand?: ((input: {
    readonly command: string
    readonly cwd: string
    readonly reason?: string | undefined
  }) => Promise<boolean>) | undefined
  readonly openAgentsOsOptions?: OpenAgentsOsBridgeOptions | undefined
}

interface InMemoryWorkspaceState {
  targetBranch: string
  archived: boolean
}

interface TrackedHostSession {
  readonly id: string
  readonly harness: "agent-q" | "openagents" | "antigravity" | "claude"
  readonly workspacePath: string
  model?: string | undefined
  title: string
  status: "idle" | "running" | "completed" | "failed" | "stopped"
  updatedAtMs: number
  subagentId?: string | undefined
  readonly messages: Array<{
    readonly index: number
    readonly role: string
    readonly text: string
    readonly createdAtMs: number
  }>
}

export function createDesktopHostControlBackend(
  deps: DesktopHostControlBackendDeps
): HostControlMcpBackend {
  const workspaceMeta = new Map<string, InMemoryWorkspaceState>()
  const sessions = new Map<string, TrackedHostSession>()

  const getOrInitWsMeta = (wsPath: string): InMemoryWorkspaceState => {
    let cur = workspaceMeta.get(wsPath)
    if (!cur) {
      cur = { targetBranch: "main", archived: false }
      workspaceMeta.set(wsPath, cur)
    }
    return cur
  }

  const buildWorkspaceSummaries = async (
    includeArchived = false
  ): Promise<ReadonlyArray<HostControlWorkspaceSummary>> => {
    const active = deps.getActiveCwd()
    const info = await listGitWorktreesAndBranches(active).catch(() => ({
      worktrees: [],
      branches: []
    }))
    const seen = new Set<string>()
    const out: Array<HostControlWorkspaceSummary> = []

    const pushWs = (wsPath: string, branch: string, repoRoot: string) => {
      const clean = path.resolve(wsPath)
      if (seen.has(clean)) return
      seen.add(clean)
      const meta = getOrInitWsMeta(clean)
      if (!includeArchived && meta.archived) return
      out.push({
        id: clean,
        name: path.basename(clean) || clean,
        path: clean,
        repoRoot,
        branch: branch || "HEAD",
        targetBranch: meta.targetBranch,
        archived: meta.archived
      })
    }

    for (const wt of info.worktrees) {
      pushWs(wt.path, wt.branch || "HEAD", active)
    }
    if (out.length === 0) {
      pushWs(active, "main", active)
    }
    for (const recent of deps.getRecentCwds()) {
      if (fs.existsSync(recent)) {
        pushWs(recent, "main", recent)
      }
    }
    return out
  }

  return {
    async whoAmI() {
      const s = deps.authManager.currentSession
      return {
        userId: s?.workosUserId ?? s?.accountId ?? null,
        email: s?.email ?? null,
        organizationId: null,
        hostName: os.hostname(),
        platform: process.platform,
        activeWorkspacePath: deps.getActiveCwd()
      }
    },

    async listRepositories() {
      const candidates = [deps.getActiveCwd(), ...deps.getRecentCwds()]
      const seen = new Set<string>()
      const repos: Array<{ path: string; displayName: string; defaultBranch: string }> = []
      for (const dir of candidates) {
        const clean = path.resolve(dir)
        if (seen.has(clean) || !fs.existsSync(clean)) continue
        seen.add(clean)
        repos.push({
          path: clean,
          displayName: path.basename(clean) || clean,
          defaultBranch: "main"
        })
      }
      return repos
    },

    async listModels() {
      const agyModels = deps.antigravityDelegate.getStatus().availableModels.map((m) => ({
        id: m.id,
        label: m.label,
        harness: "antigravity"
      }))
      return [
        { id: AGENT_Q_MODEL_OPTION_ID, label: "Agent Q", harness: "agent-q" },
        { id: "google/gemini-4-neon", label: "Gemini 4 Neon", harness: "openagents" },
        ...agyModels,
        { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", harness: "claude" }
      ]
    },

    async listWorkspaces(opts) {
      return await buildWorkspaceSummaries(opts?.includeArchived === true)
    },

    async getWorkspaces(ids) {
      const all = await buildWorkspaceSummaries(true)
      const idSet = new Set(ids.map((id) => path.resolve(id)))
      return all.filter((w) => idSet.has(w.id) || ids.includes(w.name))
    },

    async createWorkspace(input) {
      const repoRoot = path.resolve(input.repoRoot || deps.getActiveCwd())
      const branchName = (input.branch?.trim() || `ws/${input.name.trim() || randomUUID().slice(0, 8)}`)
        .replace(/[^a-zA-Z0-9._/-]/g, "-")
      const wt = await createGitWorktree(repoRoot, branchName)
      const wsPath = wt.ok && wt.path ? wt.path : repoRoot
      if (input.setupScript?.trim()) {
        await execFileAsync("/bin/sh", ["-lc", input.setupScript], {
          cwd: wsPath,
          timeout: 30_000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" }
        }).catch(() => undefined)
      }
      const meta = getOrInitWsMeta(wsPath)
      meta.archived = false
      const summary: HostControlWorkspaceSummary = {
        id: wsPath,
        name: input.name.trim() || path.basename(wsPath),
        path: wsPath,
        repoRoot,
        branch: wt.branch ?? branchName,
        targetBranch: meta.targetBranch,
        archived: false
      }

      let sessionId: string | undefined
      if (input.initialPrompt?.trim()) {
        const created = await this.createSession({
          workspacePath: wsPath,
          harness: input.harness ?? "antigravity",
          title: input.name,
          prompt: input.initialPrompt
        })
        sessionId = created.id
      }
      return {
        workspace: summary,
        ...(sessionId ? { sessionId } : {})
      }
    },

    async archiveWorkspaces(ids) {
      const archivedIds: Array<string> = []
      for (const raw of ids) {
        const clean = path.resolve(raw)
        const meta = getOrInitWsMeta(clean)
        meta.archived = true
        archivedIds.push(clean)
      }
      return { archivedIds }
    },

    async listSessions(opts) {
      const filterWs = opts?.workspaceId ? path.resolve(opts.workspaceId) : null
      const out: Array<HostControlSessionSummary> = []
      for (const s of sessions.values()) {
        if (filterWs && path.resolve(s.workspacePath) !== filterWs) continue
        out.push({
          id: s.id,
          harness: s.harness,
          title: s.title,
          status: s.status,
          workspacePath: s.workspacePath,
          updatedAtMs: s.updatedAtMs
        })
      }
      return out
    },

    async getSessions(ids) {
      const out: Array<HostControlSessionSummary> = []
      for (const id of ids) {
        const s = sessions.get(id)
        if (!s) continue
        out.push({
          id: s.id,
          harness: s.harness,
          title: s.title,
          status: s.status,
          workspacePath: s.workspacePath,
          updatedAtMs: s.updatedAtMs
        })
      }
      return out
    },

    async listConnectedHosts() {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) return []
      return (await qCtrl.listConnectedHosts()) as unknown as ReadonlyArray<Record<string, unknown>>
    },

    async createSession(input) {
      const id = `hses_${randomUUID().slice(0, 12)}`
      const wsPath = path.resolve(input.workspacePath || deps.getActiveCwd())
      const now = Date.now()
      const effectiveModel =
        input.model?.trim() ||
        (input.harness === "agent-q" ? AGENT_Q_MODEL_OPTION_ID : undefined)
      const tracked: TrackedHostSession = {
        id,
        harness: input.harness,
        workspacePath: wsPath,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        title: input.title?.trim() || `${input.harness} session`,
        status: input.prompt?.trim() ? "running" : "idle",
        updatedAtMs: now,
        messages: []
      }
      sessions.set(id, tracked)

      if (input.prompt?.trim()) {
        const promptText = input.prompt.trim()
        tracked.messages.push({
          index: tracked.messages.length,
          role: "user",
          text: promptText,
          createdAtMs: now
        })
        if (input.harness === "antigravity") {
          void deps.antigravityDelegate
            .runTask({
              description: tracked.title,
              prompt: promptText,
              cwd: wsPath,
              ...(input.model ? { model: input.model } : {})
            })
            .then((outcome) => {
              tracked.subagentId = outcome.subagentId
              tracked.status = outcome.ok ? "completed" : outcome.status === "stopped" ? "stopped" : "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: outcome.reply || outcome.errorText || "",
                createdAtMs: tracked.updatedAtMs
              })
            })
            .catch((err: unknown) => {
              tracked.status = "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: err instanceof Error ? err.message : String(err),
                createdAtMs: tracked.updatedAtMs
              })
            })
        } else if (input.harness === "claude") {
          void deps.claudeDelegate
            .runTask({
              description: tracked.title,
              prompt: promptText,
              cwd: wsPath,
              ...(input.model ? { model: input.model } : {})
            })
            .then((outcome) => {
              tracked.subagentId = outcome.subagentId
              tracked.status = outcome.ok ? "completed" : outcome.status === "stopped" ? "stopped" : "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: outcome.reply || outcome.errorText || "",
                createdAtMs: tracked.updatedAtMs
              })
            })
            .catch((err: unknown) => {
              tracked.status = "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: err instanceof Error ? err.message : String(err),
                createdAtMs: tracked.updatedAtMs
              })
            })
        } else {
          const qCtrl = deps.getAgentQControl?.() ?? null
          const eng = deps.getEngine()
          if (qCtrl) {
            void qCtrl
              .runTurn({
                conversationId: id,
                prompt: promptText,
                cwd: wsPath,
                title: tracked.title,
                ...(effectiveModel ? { model: effectiveModel } : {}),
                ...(input.inferenceHost ? { inferenceHost: input.inferenceHost } : {}),
                ...(input.executionHost ? { executionHost: input.executionHost } : {}),
                ...(input.executionCwd ? { executionCwd: input.executionCwd } : {}),
                syncUi: input.syncUi ?? false
              })
              .then((res) => {
                tracked.status = res.ok
                  ? "completed"
                  : res.ending === "interrupted" || res.ending === "cancelled"
                    ? "stopped"
                    : "failed"
                tracked.updatedAtMs = Date.now()
                tracked.messages.push({
                  index: tracked.messages.length,
                  role: "assistant",
                  text: res.reply || res.errorText || "",
                  createdAtMs: tracked.updatedAtMs
                })
              })
              .catch((err: unknown) => {
                tracked.status = "failed"
                tracked.updatedAtMs = Date.now()
                tracked.messages.push({
                  index: tracked.messages.length,
                  role: "assistant",
                  text: err instanceof Error ? err.message : String(err),
                  createdAtMs: tracked.updatedAtMs
                })
              })
          } else if (eng) {
            void eng
              .sendPrompt(promptText, {
                conversationId: id,
                cwd: wsPath,
                ...(effectiveModel ? { model: effectiveModel } : {})
              })
              .then(() => {
                tracked.status = "completed"
                tracked.updatedAtMs = Date.now()
              })
              .catch(() => {
                tracked.status = "failed"
                tracked.updatedAtMs = Date.now()
              })
          } else {
            tracked.status = "idle"
          }
        }
      }

      return {
        id: tracked.id,
        harness: tracked.harness,
        title: tracked.title,
        status: tracked.status,
        workspacePath: tracked.workspacePath,
        updatedAtMs: tracked.updatedAtMs
      }
    },

    async sendSessionMessage(input) {
      const tracked = sessions.get(input.sessionId)
      if (!tracked) {
        return { ok: false, mode: input.mode }
      }
      tracked.messages.push({
        index: tracked.messages.length,
        role: "user",
        text: input.message,
        createdAtMs: Date.now()
      })
      tracked.updatedAtMs = Date.now()
      if (tracked.subagentId) {
        if (tracked.harness === "antigravity") {
          const res = await deps.antigravityDelegate.sendMessage(tracked.subagentId, input.message)
          return { ok: res.ok, mode: input.mode }
        }
        if (tracked.harness === "claude") {
          const res = await deps.claudeDelegate.sendMessage(tracked.subagentId, input.message)
          return { ok: res.ok, mode: input.mode }
        }
      }
      if (tracked.harness === "agent-q" || tracked.harness === "openagents") {
        const qCtrl = deps.getAgentQControl?.() ?? null
        if (qCtrl) {
          if (input.mode === "steer" && tracked.status === "running") {
            const steered = await qCtrl.steer({
              conversationId: tracked.id,
              message: input.message,
              ...(tracked.model ? { model: tracked.model } : {}),
              syncUi: false
            })
            return { ok: steered.ok, mode: input.mode }
          }
          tracked.status = "running"
          void qCtrl
            .runTurn({
              conversationId: tracked.id,
              prompt: input.message,
              cwd: tracked.workspacePath,
              ...(tracked.model ? { model: tracked.model } : {}),
              syncUi: false
            })
            .then((res) => {
              tracked.status = res.ok ? "completed" : "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: res.reply || res.errorText || "",
                createdAtMs: tracked.updatedAtMs
              })
            })
            .catch((err: unknown) => {
              tracked.status = "failed"
              tracked.updatedAtMs = Date.now()
              tracked.messages.push({
                index: tracked.messages.length,
                role: "assistant",
                text: err instanceof Error ? err.message : String(err),
                createdAtMs: tracked.updatedAtMs
              })
            })
          return { ok: true, mode: input.mode }
        }
      }
      return { ok: true, mode: input.mode }
    },

    async waitForSessions(input) {
      const deadline = Date.now() + Math.min(50_000, Math.max(50, input.timeoutMs))
      const isSettled = (s: TrackedHostSession | undefined): boolean =>
        !s || s.status === "idle" || s.status === "completed" || s.status === "failed" || s.status === "stopped"

      while (Date.now() < deadline) {
        const list = input.sessionIds.map((id) => sessions.get(id))
        const done =
          input.until === "anySettled"
            ? list.some((s) => isSettled(s))
            : list.every((s) => isSettled(s))
        if (done) {
          return {
            timedOut: false,
            sessions: await this.getSessions(input.sessionIds)
          }
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      return {
        timedOut: true,
        sessions: await this.getSessions(input.sessionIds)
      }
    },

    async listSessionMessages(input) {
      const tracked = sessions.get(input.sessionId)
      if (!tracked) {
        return { messages: [], nextAfterIndex: null }
      }
      const filtered = tracked.messages.filter((m) => m.index > input.afterIndex)
      const sliced = filtered.slice(0, input.limit)
      const nextAfterIndex =
        filtered.length > sliced.length && sliced.length > 0
          ? sliced[sliced.length - 1]!.index
          : null
      return {
        messages: sliced,
        nextAfterIndex
      }
    },

    async cancelSessions(ids) {
      const cancelledIds: Array<string> = []
      for (const id of ids) {
        const tracked = sessions.get(id)
        if (!tracked) continue
        if (tracked.subagentId) {
          if (tracked.harness === "antigravity") {
            await deps.antigravityDelegate.stop(tracked.subagentId).catch(() => undefined)
          } else if (tracked.harness === "claude") {
            await deps.claudeDelegate.stop(tracked.subagentId).catch(() => undefined)
          }
        } else if (tracked.harness === "agent-q" || tracked.harness === "openagents") {
          const qCtrl = deps.getAgentQControl?.() ?? null
          if (qCtrl) {
            await qCtrl.interrupt(tracked.id).catch(() => undefined)
          } else {
            await deps.getEngine()?.interrupt(tracked.id).catch(() => undefined)
          }
        }
        tracked.status = "stopped"
        tracked.updatedAtMs = Date.now()
        cancelledIds.push(id)
      }
      return { cancelledIds }
    },

    async getWorkspaceDiff(input) {
      const wsPath = path.resolve(input.workspacePath || deps.getActiveCwd())
      const meta = getOrInitWsMeta(wsPath)
      const snap = await getGitReviewSnapshot(wsPath)
      const statLines = snap.files.map((f) => `${f.status} ${f.path} (+${f.additions}/-${f.deletions})`)
      const stat = statLines.join("\n")
      if (input.statOnly) {
        return {
          targetBranch: meta.targetBranch,
          stat,
          diff: ""
        }
      }
      if (input.filePath) {
        const d = await getGitFileDiff(wsPath, input.filePath, "working")
        return {
          targetBranch: meta.targetBranch,
          stat,
          diff: d.patch
        }
      }
      const { stdout } = await execFileAsync("git", ["diff", "HEAD"], {
        cwd: wsPath,
        timeout: 8_000,
        maxBuffer: 8 * 1024 * 1024
      }).catch(() => ({ stdout: "" }))
      return {
        targetBranch: meta.targetBranch,
        stat,
        diff: stdout
      }
    },

    async getDiffComments(input) {
      return deps.mcpStore.listDiffComments({
        repoRoot: input.repoRoot ?? deps.getActiveCwd(),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        includeResolved: input.includeResolved === true
      })
    },

    async addDiffComment(input) {
      const repoRoot = input.repoRoot ?? deps.getActiveCwd()
      const created = deps.mcpStore.addDiffComment({
        repoRoot,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        filePath: input.filePath,
        line: input.line,
        ...(input.side ? { side: input.side } : {}),
        body: input.body,
        author: "agent",
        authorName: "Antigravity"
      })
      deps.windowBus.pushIdeEventToWeb({
        kind: "diff_comments_updated",
        repoRoot,
        comments: deps.mcpStore.listDiffComments({ repoRoot })
      })
      return created
    },

    async getTerminalOutput(input) {
      const maxChars = Math.min(32_000, Math.max(256, input.maxChars ?? 8_000))
      const tabs = deps.terminalManager.listTabs()
      const scrollback = deps.terminalManager.getScrollback().slice(-maxChars)
      const activeId = deps.terminalManager.getActiveTabId()
      const filtered = input.tabId ? tabs.filter((t) => t.id === input.tabId) : tabs
      return {
        tabs: filtered.map((t) => ({
          id: t.id,
          name: t.name,
          running: t.running,
          output: t.id === activeId ? scrollback : ""
        }))
      }
    },

    async setTargetBranch(input) {
      const wsPath = path.resolve(input.workspacePath || deps.getActiveCwd())
      const meta = getOrInitWsMeta(wsPath)
      meta.targetBranch = input.targetBranch.trim() || "main"
      return { ok: true, targetBranch: meta.targetBranch }
    },

    async notifyUser(input) {
      showBackgroundNotification(
        deps.windowBus.primaryWindow(),
        deps.getNotificationsEnabled(),
        input.title || "OpenAgents",
        input.body
      )
      return { ok: true }
    },

    async runLocalCommand(input) {
      const cwd = path.resolve(input.cwd || deps.getActiveCwd())
      if (deps.confirmLocalCommand) {
        const approved = await deps.confirmLocalCommand({
          command: input.command,
          cwd,
          ...(input.reason ? { reason: input.reason } : {})
        })
        if (!approved) {
          return {
            approved: false,
            exitCode: null,
            timedOut: false,
            output: "Local command execution declined by user."
          }
        }
      }
      try {
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", input.command], {
          cwd,
          timeout: Math.min(120_000, Math.max(500, input.timeoutMs)),
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
            SSH_CONNECTION: "1",
            AGY_CLI_DISABLE_AUTO_UPDATE: "true"
          }
        })
        return {
          approved: true,
          exitCode: 0,
          timedOut: false,
          output: [stdout, stderr].filter(Boolean).join("\n")
        }
      } catch (err) {
        const e = err as NodeJS.ErrnoException & {
          code?: number | string
          killed?: boolean
          stdout?: string
          stderr?: string
        }
        return {
          approved: true,
          exitCode: typeof e.code === "number" ? e.code : 1,
          timedOut: e.killed === true,
          output: [e.stdout ?? "", e.stderr ?? "", e.message ?? ""].filter(Boolean).join("\n")
        }
      }
    },

    async getOpenAgentsOsStatus() {
      return await queryOpenAgentsOsStatus(deps.openAgentsOsOptions)
    },

    async openAgentsOsVmmControl(input) {
      const stateDir = input.stateDir ?? deps.openAgentsOsOptions?.vmmStateDir
      const client = new OpenAgentsOsVmmClient({
        binaryPath: deps.openAgentsOsOptions?.paths?.vmmBinaryPath,
        stateDir,
        timeoutMs: deps.openAgentsOsOptions?.vmmTimeoutMs,
        env: deps.openAgentsOsOptions?.env
      })
      if (input.action === "list_runs") {
        return await client.listRuns({ ...(stateDir ? { stateDir } : {}) })
      }
      if (!input.runId) {
        return { ok: false, error: `Action "${input.action}" requires runId.` }
      }
      if (input.action === "read_run_events") {
        return await client.readRunEvents({
          runId: input.runId,
          ...(stateDir ? { stateDir } : {})
        })
      }
      if (input.action === "stop_run") {
        return await client.stopRun({
          runId: input.runId,
          ...(stateDir ? { stateDir } : {})
        })
      }
      if (!input.tool) {
        return { ok: false, error: 'Action "order_run" requires tool.' }
      }
      return await client.orderRun({
        runId: input.runId,
        tool: input.tool,
        ...(stateDir ? { stateDir } : {}),
        ...(input.vmId ? { vmId: input.vmId } : {}),
        ...(input.cid !== undefined ? { cid: input.cid } : {}),
        ...(input.unixSock ? { unixSock: input.unixSock } : {}),
        ...(input.cmd !== undefined ? { cmd: input.cmd } : {}),
        ...(input.path !== undefined ? { path: input.path } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.host ? { host: input.host } : {}),
        ...(input.port !== undefined ? { port: input.port } : {}),
        ...(input.message !== undefined ? { message: input.message } : {}),
        ...(input.idempotent !== undefined ? { idempotent: input.idempotent } : {}),
        ...(input.vmRamGb !== undefined ? { vmRamGb: input.vmRamGb } : {}),
        ...(input.vmCpus !== undefined ? { vmCpus: input.vmCpus } : {})
      })
    },

    async getAgentQLedger(input) {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (qCtrl) {
        return { ok: true, ...qCtrl.getLedger(input.sessionId) }
      }
      const eng = deps.getEngine()
      if (eng) {
        return { ok: true, ...eng.getAgentQSymbolicLedger(input.sessionId) }
      }
      return { ok: false, error: "Engine not initialized." }
    },

    async listFastPathRules() {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) return { ok: false, error: "Agent Q control not initialized." }
      return qCtrl.listFastPathRules()
    },

    async testFastPathPrompt(input) {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) return { ok: false, error: "Agent Q control not initialized." }
      return await qCtrl.testFastPathPrompt(input)
    },

    async registerFastPathRule(input) {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) return { ok: false, error: "Agent Q control not initialized." }
      const rawRule = input.rule
      const normalized =
        typeof rawRule === "object" && rawRule !== null && !input.promoteActive
          ? { ...(rawRule as Record<string, unknown>), mode: "shadow" }
          : rawRule
      return qCtrl.registerFastPathRule(normalized)
    },

    async getFastPathTelemetry() {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) return { ok: false, error: "Agent Q control not initialized." }
      return qCtrl.getFastPathTelemetry()
    },

    async getExternalDelegatesStatus() {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (qCtrl) {
        return await qCtrl.getDelegatesStatus()
      }
      const [antigravity, claude] = await Promise.all([
        deps.antigravityDelegate.probe(),
        deps.claudeDelegate.probe()
      ])
      return {
        ok: true,
        enabledTargets: [
          ...(antigravity.enabled ? (["antigravity"] as const) : []),
          ...(claude.enabled ? (["claude"] as const) : [])
        ],
        antigravity,
        claude
      }
    },

    async delegateToExternalAgent(input) {
      const qCtrl = deps.getAgentQControl?.() ?? null
      if (!qCtrl) {
        return { ok: false, error: "Agent Q control coordinator is not initialized." }
      }
      return await qCtrl.delegate({
        target: input.target,
        prompt: input.prompt,
        ...(input.description ? { description: input.description } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.verifyCommand ? { verifyCommand: input.verifyCommand } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.parentSessionId ? { conversationId: input.parentSessionId } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.maxBudgetUsd !== undefined ? { maxBudgetUsd: input.maxBudgetUsd } : {})
      })
    }
  }
}
