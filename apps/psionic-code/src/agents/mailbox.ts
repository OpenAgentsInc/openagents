/**
 * Layer 2 — File-locked multi-agent mailboxes, cross-session active agent directory
 * (`registry.json`), and mailbox-based permission IPC fallback for Psionic Code (#14766).
 *
 * All JSON mutations acquire an atomic `O_EXCL` lockfile (`withFileLock` / `withFileLockSync`
 * with stale-lock recovery and bounded retry) and write via unique temp-file + `renameSync`
 * so concurrent in-process fibers and cross-session processes never lose messages or produce
 * partial/corrupted JSON.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ToolApprovalDecision, ToolApprovalHandler, ToolApprovalRequest } from "../chat/permissions.ts"
import { isProcessAlive } from "../runtime/taskRuntime.ts"
import {
  atomicWriteFileWithBackup,
  withFileLock,
  withFileLockSync,
  type FileLockOptions
} from "../runtime/trust.ts"

export const AgentDirectoryStatusSchema = Schema.Literals([
  "idle",
  "running",
  "stopped",
  "completed",
  "failed",
  "shutdown"
])
export type AgentDirectoryStatus = typeof AgentDirectoryStatusSchema.Type

export const RegisteredAgentEntrySchema = Schema.Struct({
  agentId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  teamId: Schema.optionalKey(Schema.String),
  name: Schema.NonEmptyString,
  role: Schema.NonEmptyString,
  cwd: Schema.String,
  status: AgentDirectoryStatusSchema,
  sidechainPath: Schema.optionalKey(Schema.String),
  pid: Schema.Number,
  updatedAt: Schema.NonEmptyString
})
export type RegisteredAgentEntry = typeof RegisteredAgentEntrySchema.Type

const AgentRegistryFileSchema = Schema.Struct({
  schemaVersion: Schema.Number,
  agents: Schema.Array(RegisteredAgentEntrySchema)
})
const AgentRegistryFileFromJson = Schema.fromJsonString(AgentRegistryFileSchema)

export const MailboxMessageKindSchema = Schema.Literals([
  "direct",
  "broadcast",
  "permission_request",
  "permission_response",
  "shutdown_request",
  "shutdown_ack"
])
export type MailboxMessageKind = typeof MailboxMessageKindSchema.Type

export const MailboxPermissionRequestPayloadSchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  toolName: Schema.NonEmptyString,
  summary: Schema.String,
  rawArgs: Schema.String,
  reason: Schema.optionalKey(Schema.String),
  workerId: Schema.NonEmptyString,
  workerName: Schema.optionalKey(Schema.String)
})
export type MailboxPermissionRequestPayload = typeof MailboxPermissionRequestPayloadSchema.Type

export const MailboxPermissionResponsePayloadSchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  decision: Schema.Literals(["allow", "allow-session", "deny"]),
  responderId: Schema.NonEmptyString,
  preserveMode: Schema.optionalKey(Schema.Boolean)
})
export type MailboxPermissionResponsePayload = typeof MailboxPermissionResponsePayloadSchema.Type

export const MailboxMessageSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  teamId: Schema.NonEmptyString,
  from: Schema.NonEmptyString,
  fromSessionId: Schema.optionalKey(Schema.String),
  to: Schema.NonEmptyString,
  kind: MailboxMessageKindSchema,
  body: Schema.String,
  createdAt: Schema.NonEmptyString,
  readAt: Schema.optionalKey(Schema.String),
  ackedAt: Schema.optionalKey(Schema.String),
  permissionRequest: Schema.optionalKey(MailboxPermissionRequestPayloadSchema),
  permissionResponse: Schema.optionalKey(MailboxPermissionResponsePayloadSchema)
})
export type MailboxMessage = typeof MailboxMessageSchema.Type

const MailboxInboxFileSchema = Schema.Struct({
  schemaVersion: Schema.Number,
  agentId: Schema.String,
  teamId: Schema.String,
  messages: Schema.Array(MailboxMessageSchema)
})
const MailboxInboxFileFromJson = Schema.fromJsonString(MailboxInboxFileSchema)

export const DEFAULT_MAILBOX_LOCK_OPTIONS: FileLockOptions = {
  timeoutMs: 15_000,
  staleLockMs: 10_000,
  retryDelayMs: 4
}

export type TeamsWriteGuard = (targetPath: string, operation: string) => void

let activeTeamsWriteGuard: TeamsWriteGuard | undefined

/**
 * @internal Test-only hook used by Vitest setup to block and report unisolated
 * writes targeting the user's real `~/.openagents/psionic-code/teams` directory.
 */
export function setTeamsWriteGuardForTests(guard: TeamsWriteGuard | undefined): void {
  activeTeamsWriteGuard = guard
}

export function getTeamsWriteGuardForTests(): TeamsWriteGuard | undefined {
  return activeTeamsWriteGuard
}

export function assertTeamsWriteAllowed(targetPath: string, operation: string): void {
  activeTeamsWriteGuard?.(targetPath, operation)
}

/**
 * Check whether a registered agent's PID is still alive via `process.kill(pid, 0)`.
 * Returns `false` for non-integer / invalid PIDs (`<= 1`) or `ESRCH` (no such process);
 * returns `true` when the process exists (including `EPERM`).
 */
export function isRegistryEntryPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  return isProcessAlive(pid)
}

export function resolveTeamsDir(options?: {
  readonly homeDir?: string | undefined
  readonly teamsDir?: string | undefined
}): string {
  const explicit = options?.teamsDir?.trim()
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  const home = options?.homeDir?.trim() || os.homedir()
  return path.join(home, ".openagents", "psionic-code", "teams")
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]+/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback
}

function makeMessageId(): string {
  return `msg_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`
}

function makePermissionRequestId(): string {
  return `perm_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export interface TeamMailboxStoreOptions {
  readonly homeDir?: string | undefined
  readonly teamsDir?: string | undefined
  readonly lockOptions?: FileLockOptions | undefined
  readonly aliveCheck?: ((pid: number) => boolean) | undefined
}

export interface RegisterAgentInput {
  readonly agentId: string
  readonly sessionId: string
  readonly teamId?: string | undefined
  readonly name: string
  readonly role: string
  readonly cwd: string
  readonly status: AgentDirectoryStatus
  readonly sidechainPath?: string | undefined
  readonly pid?: number | undefined
  readonly updatedAt?: string | undefined
}

export interface SendMailboxMessageInput {
  readonly teamId: string
  readonly from: string
  readonly fromSessionId?: string | undefined
  readonly to: string
  readonly body: string
  readonly kind?: MailboxMessageKind | undefined
  readonly permissionRequest?: MailboxPermissionRequestPayload | undefined
  readonly permissionResponse?: MailboxPermissionResponsePayload | undefined
  readonly targetTeamId?: string | undefined
}

export interface SendMailboxMessageResult {
  readonly ok: boolean
  readonly deliveredTo: ReadonlyArray<string>
  readonly messages: ReadonlyArray<MailboxMessage>
  readonly crossSession: boolean
  readonly targetTeamId: string
  readonly error?: string | undefined
}

export interface ReadInboxOptions {
  readonly teamId: string
  readonly unreadOnly?: boolean | undefined
  readonly unackedOnly?: boolean | undefined
  readonly markRead?: boolean | undefined
  readonly kind?: MailboxMessageKind | undefined
}

export interface ListRegisteredAgentsOptions {
  readonly sessionId?: string | undefined
  readonly teamId?: string | undefined
  readonly includeStale?: boolean | undefined
  readonly includeShutdown?: boolean | undefined
  readonly aliveCheck?: ((pid: number) => boolean) | undefined
}

export interface MailboxPermissionRequestOptions {
  readonly teamId: string
  readonly leaderId: string
  readonly workerId: string
  readonly workerName?: string | undefined
  readonly workerSessionId?: string | undefined
  readonly request: ToolApprovalRequest
  readonly timeoutMs?: number | undefined
  readonly pollIntervalMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ProcessPendingPermissionsOptions {
  readonly teamId: string
  readonly leaderId: string
  readonly onApprovalRequest: ToolApprovalHandler
  readonly onAllowSessionRule?: ((toolName: string, pattern?: string) => void) | undefined
}

export interface ProcessedPermissionItem {
  readonly requestId: string
  readonly workerId: string
  readonly toolName: string
  readonly decision: ToolApprovalDecision
  readonly preserveMode: boolean
}

export class TeamMailboxStore {
  readonly teamsDir: string
  private readonly lockOptions: FileLockOptions
  private readonly aliveCheck: (pid: number) => boolean

  constructor(options: TeamMailboxStoreOptions = {}) {
    this.teamsDir = resolveTeamsDir(options)
    this.lockOptions = {
      ...DEFAULT_MAILBOX_LOCK_OPTIONS,
      ...options.lockOptions
    }
    this.aliveCheck = options.aliveCheck ?? isRegistryEntryPidAlive
  }

  getRegistryFilePath(): string {
    return path.join(this.teamsDir, "registry.json")
  }

  getInboxFilePath(teamId: string, agentId: string): string {
    const safeTeam = sanitizeFileSegment(teamId, "default")
    const safeAgent = sanitizeFileSegment(agentId, "agent")
    return path.join(this.teamsDir, safeTeam, "inboxes", `${safeAgent}.json`)
  }

  private readRegistryUnlocked(): Array<RegisteredAgentEntry> {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return []
    try {
      const raw = fs.readFileSync(filePath, "utf8")
      const decoded = Schema.decodeOption(AgentRegistryFileFromJson)(raw)
      if (Option.isNone(decoded)) return []
      return [...decoded.value.agents]
    } catch {
      return []
    }
  }

  private writeRegistryUnlocked(agents: ReadonlyArray<RegisteredAgentEntry>): void {
    const filePath = this.getRegistryFilePath()
    assertTeamsWriteAllowed(filePath, "writeRegistry")
    const payload = `${JSON.stringify({ schemaVersion: 1, agents }, null, 2)}\n`
    atomicWriteFileWithBackup(filePath, payload, { mode: 0o600, preserveBackup: false })
  }

  private partitionLiveEntries(
    entries: ReadonlyArray<RegisteredAgentEntry>,
    alive: (pid: number) => boolean = this.aliveCheck
  ): {
    readonly live: Array<RegisteredAgentEntry>
    readonly prunedCount: number
  } {
    const live: Array<RegisteredAgentEntry> = []
    let prunedCount = 0
    for (const entry of entries) {
      if (alive(entry.pid)) {
        live.push(entry)
      } else {
        prunedCount += 1
      }
    }
    return { live, prunedCount }
  }

  private readInboxUnlocked(filePath: string): Array<MailboxMessage> {
    if (!fs.existsSync(filePath)) return []
    try {
      const raw = fs.readFileSync(filePath, "utf8")
      const decoded = Schema.decodeOption(MailboxInboxFileFromJson)(raw)
      if (Option.isNone(decoded)) return []
      return [...decoded.value.messages]
    } catch {
      return []
    }
  }

  private writeInboxUnlocked(
    filePath: string,
    teamId: string,
    agentId: string,
    messages: ReadonlyArray<MailboxMessage>
  ): void {
    assertTeamsWriteAllowed(filePath, "writeInbox")
    const payload = `${JSON.stringify(
      {
        schemaVersion: 1,
        agentId,
        teamId,
        messages
      },
      null,
      2
    )}\n`
    atomicWriteFileWithBackup(filePath, payload, { mode: 0o600, preserveBackup: false })
  }

  private upsertRegistryEntry(
    entries: Array<RegisteredAgentEntry>,
    input: RegisterAgentInput
  ): RegisteredAgentEntry {
    const next: RegisteredAgentEntry = {
      agentId: input.agentId.trim(),
      sessionId: input.sessionId.trim(),
      teamId: (input.teamId ?? input.sessionId).trim(),
      name: input.name.trim() || input.agentId.trim(),
      role: input.role.trim() || "agent",
      cwd: input.cwd,
      status: input.status,
      ...(input.sidechainPath !== undefined && input.sidechainPath.trim().length > 0
        ? { sidechainPath: input.sidechainPath }
        : {}),
      pid: input.pid ?? process.pid,
      updatedAt: input.updatedAt ?? new Date().toISOString()
    }
    const { live } = this.partitionLiveEntries(entries)
    const filtered = live.filter(
      (e) => !(e.agentId === next.agentId && e.sessionId === next.sessionId)
    )
    filtered.push(next)
    filtered.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.agentId.localeCompare(b.agentId))
    this.writeRegistryUnlocked(filtered)
    return next
  }

  registerAgentSync(input: RegisterAgentInput): RegisteredAgentEntry {
    const filePath = this.getRegistryFilePath()
    assertTeamsWriteAllowed(filePath, "registerAgentSync")
    return withFileLockSync(
      filePath,
      () => this.upsertRegistryEntry(this.readRegistryUnlocked(), input),
      this.lockOptions
    )
  }

  async registerAgent(input: RegisterAgentInput): Promise<RegisteredAgentEntry> {
    const filePath = this.getRegistryFilePath()
    assertTeamsWriteAllowed(filePath, "registerAgent")
    return withFileLock(
      filePath,
      () => this.upsertRegistryEntry(this.readRegistryUnlocked(), input),
      this.lockOptions
    )
  }

  updateAgentStatusSync(
    agentId: string,
    sessionId: string,
    patch: {
      readonly status?: AgentDirectoryStatus | undefined
      readonly sidechainPath?: string | undefined
      readonly name?: string | undefined
      readonly role?: string | undefined
    }
  ): RegisteredAgentEntry | undefined {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return undefined
    assertTeamsWriteAllowed(filePath, "updateAgentStatusSync")
    return withFileLockSync(
      filePath,
      () => {
        const { live, prunedCount } = this.partitionLiveEntries(this.readRegistryUnlocked())
        let updated: RegisteredAgentEntry | undefined
        const next = live.map((e) => {
          if (e.agentId !== agentId || e.sessionId !== sessionId) return e
          updated = {
            ...e,
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.sidechainPath !== undefined ? { sidechainPath: patch.sidechainPath } : {}),
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.role !== undefined ? { role: patch.role } : {}),
            updatedAt: new Date().toISOString()
          }
          return updated
        })
        if (updated || prunedCount > 0) {
          this.writeRegistryUnlocked(next)
        }
        return updated
      },
      this.lockOptions
    )
  }

  async updateAgentStatus(
    agentId: string,
    sessionId: string,
    patch: {
      readonly status?: AgentDirectoryStatus | undefined
      readonly sidechainPath?: string | undefined
      readonly name?: string | undefined
      readonly role?: string | undefined
    }
  ): Promise<RegisteredAgentEntry | undefined> {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return undefined
    assertTeamsWriteAllowed(filePath, "updateAgentStatus")
    return withFileLock(
      filePath,
      () => {
        const { live, prunedCount } = this.partitionLiveEntries(this.readRegistryUnlocked())
        let updated: RegisteredAgentEntry | undefined
        const next = live.map((e) => {
          if (e.agentId !== agentId || e.sessionId !== sessionId) return e
          updated = {
            ...e,
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.sidechainPath !== undefined ? { sidechainPath: patch.sidechainPath } : {}),
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.role !== undefined ? { role: patch.role } : {}),
            updatedAt: new Date().toISOString()
          }
          return updated
        })
        if (updated || prunedCount > 0) {
          this.writeRegistryUnlocked(next)
        }
        return updated
      },
      this.lockOptions
    )
  }

  unregisterAgentSync(agentId: string, sessionId?: string): boolean {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return false
    assertTeamsWriteAllowed(filePath, "unregisterAgentSync")
    return withFileLockSync(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        const { live, prunedCount } = this.partitionLiveEntries(entries)
        const remaining = live.filter((e) =>
          sessionId !== undefined
            ? !(e.agentId === agentId && e.sessionId === sessionId)
            : e.agentId !== agentId
        )
        const removedTarget = remaining.length !== live.length
        if (removedTarget || prunedCount > 0) {
          this.writeRegistryUnlocked(remaining)
        }
        return removedTarget
      },
      this.lockOptions
    )
  }

  async unregisterAgent(agentId: string, sessionId?: string): Promise<boolean> {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return false
    assertTeamsWriteAllowed(filePath, "unregisterAgent")
    return withFileLock(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        const { live, prunedCount } = this.partitionLiveEntries(entries)
        const remaining = live.filter((e) =>
          sessionId !== undefined
            ? !(e.agentId === agentId && e.sessionId === sessionId)
            : e.agentId !== agentId
        )
        const removedTarget = remaining.length !== live.length
        if (removedTarget || prunedCount > 0) {
          this.writeRegistryUnlocked(remaining)
        }
        return removedTarget
      },
      this.lockOptions
    )
  }

  unregisterSessionSync(sessionId: string): number {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return 0
    assertTeamsWriteAllowed(filePath, "unregisterSessionSync")
    return withFileLockSync(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        const { live, prunedCount } = this.partitionLiveEntries(entries)
        const remaining = live.filter((e) => e.sessionId !== sessionId)
        const removedCount = live.length - remaining.length
        if (removedCount > 0 || prunedCount > 0) {
          this.writeRegistryUnlocked(remaining)
        }
        return removedCount
      },
      this.lockOptions
    )
  }

  pruneDeadAgentsSync(aliveCheck?: (pid: number) => boolean): number {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return 0
    assertTeamsWriteAllowed(filePath, "pruneDeadAgentsSync")
    const alive = aliveCheck ?? this.aliveCheck
    return withFileLockSync(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        const { live, prunedCount } = this.partitionLiveEntries(entries, alive)
        if (prunedCount > 0) {
          this.writeRegistryUnlocked(live)
        }
        return prunedCount
      },
      this.lockOptions
    )
  }

  async pruneDeadAgents(aliveCheck?: (pid: number) => boolean): Promise<number> {
    const filePath = this.getRegistryFilePath()
    if (!fs.existsSync(filePath)) return 0
    assertTeamsWriteAllowed(filePath, "pruneDeadAgents")
    const alive = aliveCheck ?? this.aliveCheck
    return withFileLock(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        const { live, prunedCount } = this.partitionLiveEntries(entries, alive)
        if (prunedCount > 0) {
          this.writeRegistryUnlocked(live)
        }
        return prunedCount
      },
      this.lockOptions
    )
  }

  listRegisteredAgentsSync(
    options: ListRegisteredAgentsOptions = {}
  ): ReadonlyArray<RegisteredAgentEntry> {
    const filePath = this.getRegistryFilePath()
    assertTeamsWriteAllowed(filePath, "listRegisteredAgentsSync")
    if (!fs.existsSync(filePath)) return []
    const alive = options.aliveCheck ?? this.aliveCheck
    return withFileLockSync(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        if (options.includeStale !== true) {
          const { live, prunedCount } = this.partitionLiveEntries(entries, alive)
          if (prunedCount > 0) {
            try {
              this.writeRegistryUnlocked(live)
            } catch {
              // Best-effort pruning if registry file is read-only
            }
          }
          return this.filterRegisteredAgents(live, options, alive)
        }
        return this.filterRegisteredAgents(entries, options, alive)
      },
      this.lockOptions
    )
  }

  async listRegisteredAgents(
    options: ListRegisteredAgentsOptions = {}
  ): Promise<ReadonlyArray<RegisteredAgentEntry>> {
    const filePath = this.getRegistryFilePath()
    assertTeamsWriteAllowed(filePath, "listRegisteredAgents")
    if (!fs.existsSync(filePath)) return []
    const alive = options.aliveCheck ?? this.aliveCheck
    return withFileLock(
      filePath,
      () => {
        const entries = this.readRegistryUnlocked()
        if (options.includeStale !== true) {
          const { live, prunedCount } = this.partitionLiveEntries(entries, alive)
          if (prunedCount > 0) {
            try {
              this.writeRegistryUnlocked(live)
            } catch {
              // Best-effort pruning if registry file is read-only
            }
          }
          return this.filterRegisteredAgents(live, options, alive)
        }
        return this.filterRegisteredAgents(entries, options, alive)
      },
      this.lockOptions
    )
  }

  private filterRegisteredAgents(
    entries: ReadonlyArray<RegisteredAgentEntry>,
    options: ListRegisteredAgentsOptions,
    alive: (pid: number) => boolean
  ): ReadonlyArray<RegisteredAgentEntry> {
    return entries.filter((entry) => {
      if (options.sessionId !== undefined && entry.sessionId !== options.sessionId) {
        return false
      }
      if (options.teamId !== undefined && (entry.teamId ?? entry.sessionId) !== options.teamId) {
        return false
      }
      if (options.includeShutdown !== true && entry.status === "shutdown") {
        return false
      }
      if (options.includeStale !== true && !alive(entry.pid)) {
        return false
      }
      return true
    })
  }

  async findRegisteredAgent(
    selector: string,
    options: { readonly includeStale?: boolean | undefined; readonly includeShutdown?: boolean | undefined } = {}
  ): Promise<RegisteredAgentEntry | undefined> {
    const trimmed = selector.trim()
    if (trimmed.length === 0) return undefined
    const all = await this.listRegisteredAgents({
      includeStale: options.includeStale ?? false,
      includeShutdown: options.includeShutdown ?? true
    })
    // 1. Exact `sessionId:agentId` composite match
    const byComposite = all.find((e) => `${e.sessionId}:${e.agentId}` === trimmed)
    if (byComposite) return byComposite
    // 2. Exact `agentId` match (prefer newest updatedAt)
    const byId = all
      .filter((e) => e.agentId === trimmed)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    if (byId[0]) return byId[0]
    // 3. Exact case-insensitive `name` match
    const lower = trimmed.toLowerCase()
    const byName = all
      .filter((e) => e.name.toLowerCase() === lower)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return byName[0]
  }

  async sendMessage(input: SendMailboxMessageInput): Promise<SendMailboxMessageResult> {
    const to = input.to.trim()
    if (to.length === 0) {
      return {
        ok: false,
        deliveredTo: [],
        messages: [],
        crossSession: false,
        targetTeamId: input.teamId,
        error: "Recipient 'to' must be a non-empty agentId or '*'."
      }
    }

    if (to === "*") {
      const teamAgents = await this.listRegisteredAgents({
        teamId: input.teamId,
        includeShutdown: false
      })
      const recipients = teamAgents
        .map((a) => a.agentId)
        .filter((id) => id !== input.from)
      const uniqueRecipients = [...new Set(recipients)]
      const delivered: Array<MailboxMessage> = []
      for (const recipientId of uniqueRecipients) {
        const msg = await this.appendMessageToInbox(input.teamId, recipientId, {
          id: makeMessageId(),
          teamId: input.teamId,
          from: input.from,
          ...(input.fromSessionId !== undefined ? { fromSessionId: input.fromSessionId } : {}),
          to: "*",
          kind: input.kind ?? "broadcast",
          body: input.body,
          createdAt: new Date().toISOString()
        })
        delivered.push(msg)
      }
      return {
        ok: true,
        deliveredTo: uniqueRecipients,
        messages: delivered,
        crossSession: false,
        targetTeamId: input.teamId
      }
    }

    let resolvedTeamId = input.targetTeamId ?? input.teamId
    let resolvedAgentId = to
    let crossSession = false

    if (input.targetTeamId === undefined) {
      const registered = await this.findRegisteredAgent(to, { includeShutdown: true })
      if (registered) {
        resolvedAgentId = registered.agentId
        resolvedTeamId = registered.teamId ?? registered.sessionId
        if (input.fromSessionId !== undefined && registered.sessionId !== input.fromSessionId) {
          crossSession = true
        } else if (resolvedTeamId !== input.teamId) {
          crossSession = true
        }
      }
    } else if (input.targetTeamId !== input.teamId) {
      crossSession = true
    }

    const msg: MailboxMessage = {
      id: makeMessageId(),
      teamId: resolvedTeamId,
      from: input.from,
      ...(input.fromSessionId !== undefined ? { fromSessionId: input.fromSessionId } : {}),
      to: resolvedAgentId,
      kind: input.kind ?? "direct",
      body: input.body,
      createdAt: new Date().toISOString(),
      ...(input.permissionRequest !== undefined ? { permissionRequest: input.permissionRequest } : {}),
      ...(input.permissionResponse !== undefined
        ? { permissionResponse: input.permissionResponse }
        : {})
    }

    const stored = await this.appendMessageToInbox(resolvedTeamId, resolvedAgentId, msg)
    return {
      ok: true,
      deliveredTo: [resolvedAgentId],
      messages: [stored],
      crossSession,
      targetTeamId: resolvedTeamId
    }
  }

  private async appendMessageToInbox(
    teamId: string,
    agentId: string,
    message: MailboxMessage
  ): Promise<MailboxMessage> {
    const filePath = this.getInboxFilePath(teamId, agentId)
    assertTeamsWriteAllowed(filePath, "appendMessageToInbox")
    return withFileLock(
      filePath,
      () => {
        const existing = this.readInboxUnlocked(filePath)
        existing.push(message)
        this.writeInboxUnlocked(filePath, teamId, agentId, existing)
        return message
      },
      this.lockOptions
    )
  }

  async readInbox(
    agentId: string,
    options: ReadInboxOptions
  ): Promise<ReadonlyArray<MailboxMessage>> {
    const filePath = this.getInboxFilePath(options.teamId, agentId)
    if (options.markRead === true) {
      assertTeamsWriteAllowed(filePath, "readInbox(markRead)")
    }
    if (!fs.existsSync(filePath)) return []
    return withFileLock(
      filePath,
      () => {
        const messages = this.readInboxUnlocked(filePath)
        const nowIso = new Date().toISOString()
        let modified = false
        const selected: Array<MailboxMessage> = []
        const updated = messages.map((msg) => {
          if (options.kind !== undefined && msg.kind !== options.kind) return msg
          if (options.unreadOnly === true && msg.readAt !== undefined) return msg
          if (options.unackedOnly === true && msg.ackedAt !== undefined) return msg

          if (options.markRead === true && msg.readAt === undefined) {
            const stamped: MailboxMessage = { ...msg, readAt: nowIso }
            modified = true
            selected.push(stamped)
            return stamped
          }
          selected.push(msg)
          return msg
        })
        if (modified) {
          this.writeInboxUnlocked(filePath, options.teamId, agentId, updated)
        }
        return selected
      },
      this.lockOptions
    )
  }

  readInboxSync(
    agentId: string,
    options: Pick<ReadInboxOptions, "teamId" | "unreadOnly" | "unackedOnly" | "kind">
  ): ReadonlyArray<MailboxMessage> {
    const filePath = this.getInboxFilePath(options.teamId, agentId)
    if (!fs.existsSync(filePath)) return []
    return withFileLockSync(
      filePath,
      () => {
        const messages = this.readInboxUnlocked(filePath)
        return messages.filter((msg) => {
          if (options.kind !== undefined && msg.kind !== options.kind) return false
          if (options.unreadOnly === true && msg.readAt !== undefined) return false
          if (options.unackedOnly === true && msg.ackedAt !== undefined) return false
          return true
        })
      },
      this.lockOptions
    )
  }

  async ackMessages(
    agentId: string,
    messageIds: ReadonlyArray<string>,
    options: { readonly teamId: string }
  ): Promise<number> {
    if (messageIds.length === 0) return 0
    const filePath = this.getInboxFilePath(options.teamId, agentId)
    assertTeamsWriteAllowed(filePath, "ackMessages")
    if (!fs.existsSync(filePath)) return 0
    const idSet = new Set(messageIds)
    return withFileLock(
      filePath,
      () => {
        const messages = this.readInboxUnlocked(filePath)
        const nowIso = new Date().toISOString()
        let count = 0
        const updated = messages.map((msg) => {
          if (!idSet.has(msg.id)) return msg
          if (msg.ackedAt !== undefined) return msg
          count += 1
          return {
            ...msg,
            readAt: msg.readAt ?? nowIso,
            ackedAt: nowIso
          }
        })
        if (count > 0) {
          this.writeInboxUnlocked(filePath, options.teamId, agentId, updated)
        }
        return count
      },
      this.lockOptions
    )
  }

  /**
   * Out-of-process worker permission IPC fallback: posts a `permission_request` message
   * into the leader's file-locked inbox and polls the worker's own inbox for the matching
   * `permission_response` until resolved, aborted, or timed out (failing closed to `"deny"`).
   */
  async requestPermissionViaMailbox(
    options: MailboxPermissionRequestOptions
  ): Promise<{ readonly requestId: string; readonly decision: ToolApprovalDecision; readonly timedOut: boolean }> {
    const requestId = makePermissionRequestId()
    const timeoutMs = Math.max(50, options.timeoutMs ?? 15_000)
    const pollIntervalMs = Math.max(5, options.pollIntervalMs ?? 20)

    await this.sendMessage({
      teamId: options.teamId,
      targetTeamId: options.teamId,
      from: options.workerId,
      ...(options.workerSessionId !== undefined ? { fromSessionId: options.workerSessionId } : {}),
      to: options.leaderId,
      kind: "permission_request",
      body: `[worker:${options.workerName ?? options.workerId}] Permission request for ${options.request.toolName}(${options.request.summary})`,
      permissionRequest: {
        requestId,
        toolName: options.request.toolName,
        summary: options.request.summary,
        rawArgs: options.request.rawArgs,
        ...(options.request.reason !== undefined ? { reason: options.request.reason } : {}),
        workerId: options.workerId,
        ...(options.workerName !== undefined ? { workerName: options.workerName } : {})
      }
    })

    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        return { requestId, decision: "deny", timedOut: false }
      }
      const responses = await this.readInbox(options.workerId, {
        teamId: options.teamId,
        kind: "permission_response",
        unackedOnly: true,
        markRead: true
      })
      const match = responses.find((m) => m.permissionResponse?.requestId === requestId)
      if (match?.permissionResponse) {
        await this.ackMessages(options.workerId, [match.id], { teamId: options.teamId })
        return {
          requestId,
          decision: match.permissionResponse.decision,
          timedOut: false
        }
      }
      await sleepAbortable(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())), options.signal)
    }

    return { requestId, decision: "deny", timedOut: true }
  }

  async respondToPermissionViaMailbox(options: {
    readonly teamId: string
    readonly leaderId: string
    readonly workerId: string
    readonly requestId: string
    readonly decision: ToolApprovalDecision
    readonly preserveMode?: boolean | undefined
    readonly requestMessageId?: string | undefined
  }): Promise<MailboxMessage> {
    if (options.requestMessageId) {
      await this.ackMessages(options.leaderId, [options.requestMessageId], {
        teamId: options.teamId
      })
    }
    const res = await this.sendMessage({
      teamId: options.teamId,
      targetTeamId: options.teamId,
      from: options.leaderId,
      to: options.workerId,
      kind: "permission_response",
      body: `Permission ${options.decision} for request ${options.requestId}`,
      permissionResponse: {
        requestId: options.requestId,
        decision: options.decision,
        responderId: options.leaderId,
        preserveMode: options.preserveMode ?? true
      }
    })
    return res.messages[0]!
  }

  /**
   * Leader helper: drains unacked `permission_request` messages from the leader's inbox,
   * invokes `onApprovalRequest` with explicit worker attribution (`workerId` / `workerName`),
   * writes back `"allow-session"` rules with `preserveMode: true`, and posts the
   * `permission_response` back to each worker's file-locked inbox.
   */
  async processPendingPermissionRequests(
    options: ProcessPendingPermissionsOptions
  ): Promise<ReadonlyArray<ProcessedPermissionItem>> {
    const pending = await this.readInbox(options.leaderId, {
      teamId: options.teamId,
      kind: "permission_request",
      unackedOnly: true,
      markRead: true
    })
    const processed: Array<ProcessedPermissionItem> = []
    for (const msg of pending) {
      const payload = msg.permissionRequest
      if (!payload) continue
      const badge = payload.workerName
        ? `${payload.workerName} (${payload.workerId})`
        : payload.workerId
      const reason = payload.reason?.includes(`[worker:`)
        ? payload.reason
        : `[worker: ${badge}] ${payload.reason ?? "worker permission request"}`
      const decision = await options.onApprovalRequest({
        toolName: payload.toolName,
        summary: payload.summary,
        rawArgs: payload.rawArgs,
        reason,
        workerId: payload.workerId,
        ...(payload.workerName !== undefined ? { workerName: payload.workerName } : {})
      })
      if (decision === "allow-session") {
        options.onAllowSessionRule?.(payload.toolName)
      }
      await this.respondToPermissionViaMailbox({
        teamId: options.teamId,
        leaderId: options.leaderId,
        workerId: payload.workerId,
        requestId: payload.requestId,
        decision,
        preserveMode: true,
        requestMessageId: msg.id
      })
      processed.push({
        requestId: payload.requestId,
        workerId: payload.workerId,
        toolName: payload.toolName,
        decision,
        preserveMode: true
      })
    }
    return processed
  }
}
