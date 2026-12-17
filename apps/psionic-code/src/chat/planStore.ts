/**
 * Layer 2 — Persistent per-session Plan Mode store (`~/.openagents/psionic-code/plans/<sessionId>.md`).
 *
 * Manages the full Plan Mode lifecycle (`inactive` -> `drafting` -> `awaiting_approval` ->
 * `approved` / `drafting` revision loop), atomically persists the active Markdown plan file
 * and sidecar metadata on disk, supports live reload after external `$EDITOR` (`Ctrl+G`)
 * edits, and exposes `isPlanFilePath()` so `ChatSession` can permit `write`/`edit` strictly
 * to the session's active plan file while read-only `plan` permission mode is active.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PSIONIC_PLAN_STATE_SCHEMA } from "@openagentsinc/shared/psionic-code-wire.ts"
import type { AgentPermissionMode } from "./permissions.ts"

export const PlanStatusSchema = Schema.Literals([
  "inactive",
  "drafting",
  "awaiting_approval",
  "approved",
  "rejected"
])
export type PlanStatus = typeof PlanStatusSchema.Type

export const PlanAllowedPromptSchema = Schema.Struct({
  tool: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString
})
export type PlanAllowedPrompt = typeof PlanAllowedPromptSchema.Type

export interface PlanSessionState {
  readonly sessionId: string
  readonly active: boolean
  readonly status: PlanStatus
  readonly planPath: string
  readonly title?: string | undefined
  readonly content: string
  readonly allowedPrompts: ReadonlyArray<PlanAllowedPrompt>
  readonly previousPermissionMode?: AgentPermissionMode | undefined
  readonly enteredAt?: string | undefined
  readonly updatedAt?: string | undefined
  readonly approvedAt?: string | undefined
  readonly revisionCount: number
  readonly lastFeedback?: string | undefined
}

export interface PlanStoreOptions {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly plansDir?: string | undefined
  readonly now?: (() => string) | undefined
}

const PlanMetaSidecarSchema = Schema.Struct({
  schema: Schema.optionalKey(Schema.String),
  sessionId: Schema.NonEmptyString,
  active: Schema.Boolean,
  status: PlanStatusSchema,
  title: Schema.optionalKey(Schema.String),
  allowedPrompts: Schema.optionalKey(Schema.Array(PlanAllowedPromptSchema)),
  previousPermissionMode: Schema.optionalKey(Schema.String),
  enteredAt: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  approvedAt: Schema.optionalKey(Schema.String),
  revisionCount: Schema.optionalKey(Schema.Number),
  lastFeedback: Schema.optionalKey(Schema.String)
})

const PlanMetaSidecarFromJson = Schema.fromJsonString(PlanMetaSidecarSchema)

function sanitizeSessionSegment(sessionId: string): string {
  const cleaned = sessionId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return cleaned.length > 0 ? cleaned : "psionic-plan"
}

export function resolvePlansDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "plans")
}

export function resolvePlanFilePath(options: {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly plansDir?: string | undefined
}): string {
  const dir =
    options.plansDir && options.plansDir.trim().length > 0
      ? path.resolve(options.plansDir)
      : resolvePlansDir(options.homeDir)
  return path.join(dir, `${sanitizeSessionSegment(options.sessionId)}.md`)
}

function resolvePlanMetaPath(planPath: string): string {
  return planPath.endsWith(".md") ? `${planPath.slice(0, -3)}.meta.json` : `${planPath}.meta.json`
}

/**
 * Extract a concise plan title from the first Markdown `# Heading` or first non-empty line.
 */
export function extractPlanTitle(markdown: string): string | undefined {
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    const heading = /^#{1,3}\s+(.+?)\s*#*$/.exec(trimmed)
    if (heading && heading[1]) {
      return heading[1].trim().slice(0, 100)
    }
    return trimmed.slice(0, 100)
  }
  return undefined
}

function canonicalizePathBestEffort(target: string): string {
  const resolved = path.resolve(target)
  try {
    return fs.realpathSync(resolved)
  } catch {
    try {
      const parentReal = fs.realpathSync(path.dirname(resolved))
      return path.join(parentReal, path.basename(resolved))
    } catch {
      return resolved
    }
  }
}

/**
 * Returns `true` when `candidatePath` resolves to the exact active session plan
 * markdown file, allowing `write`/`edit` on the plan file while in read-only plan mode.
 */
export function isPlanFilePath(candidatePath: string, activePlanPath: string): boolean {
  if (!candidatePath.trim() || !activePlanPath.trim()) return false
  return canonicalizePathBestEffort(candidatePath) === canonicalizePathBestEffort(activePlanPath)
}

function atomicWriteUtf8(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
}

export class PlanStore {
  private readonly homeDir?: string | undefined
  private readonly plansDir?: string | undefined
  private readonly now: () => string
  private readonly listeners = new Set<(state: PlanSessionState) => void>()
  private state: PlanSessionState

  constructor(options: PlanStoreOptions) {
    this.homeDir = options.homeDir
    this.plansDir = options.plansDir
    this.now = options.now ?? (() => new Date().toISOString())
    this.state = this.loadStateForSession(options.sessionId)
  }

  private loadStateForSession(sessionId: string): PlanSessionState {
    const planPath = resolvePlanFilePath({
      sessionId,
      homeDir: this.homeDir,
      plansDir: this.plansDir
    })
    let content = ""
    if (fs.existsSync(planPath)) {
      try {
        content = fs.readFileSync(planPath, "utf8")
      } catch {
        content = ""
      }
    }

    const metaPath = resolvePlanMetaPath(planPath)
    if (fs.existsSync(metaPath)) {
      try {
        const rawMeta = fs.readFileSync(metaPath, "utf8")
        const decoded = Schema.decodeOption(PlanMetaSidecarFromJson)(rawMeta)
        if (Option.isSome(decoded)) {
          const m = decoded.value
          const title = m.title ?? extractPlanTitle(content)
          return {
            sessionId,
            active: m.active,
            status: m.status,
            planPath,
            ...(title !== undefined ? { title } : {}),
            content,
            allowedPrompts: m.allowedPrompts ?? [],
            ...(m.previousPermissionMode !== undefined
              ? { previousPermissionMode: m.previousPermissionMode as AgentPermissionMode }
              : {}),
            ...(m.enteredAt !== undefined ? { enteredAt: m.enteredAt } : {}),
            ...(m.updatedAt !== undefined ? { updatedAt: m.updatedAt } : {}),
            ...(m.approvedAt !== undefined ? { approvedAt: m.approvedAt } : {}),
            revisionCount: m.revisionCount ?? 0,
            ...(m.lastFeedback !== undefined ? { lastFeedback: m.lastFeedback } : {})
          }
        }
      } catch {
        // Fall through to clean state
      }
    }

    const extractedTitle = extractPlanTitle(content)
    return {
      sessionId,
      active: false,
      status: "inactive",
      planPath,
      ...(extractedTitle !== undefined ? { title: extractedTitle } : {}),
      content,
      allowedPrompts: [],
      revisionCount: 0
    }
  }

  private persistMeta(): void {
    const metaPath = resolvePlanMetaPath(this.state.planPath)
    const payload = {
      schema: PSIONIC_PLAN_STATE_SCHEMA,
      sessionId: this.state.sessionId,
      active: this.state.active,
      status: this.state.status,
      ...(this.state.title !== undefined ? { title: this.state.title } : {}),
      allowedPrompts: this.state.allowedPrompts,
      ...(this.state.previousPermissionMode !== undefined
        ? { previousPermissionMode: this.state.previousPermissionMode }
        : {}),
      ...(this.state.enteredAt !== undefined ? { enteredAt: this.state.enteredAt } : {}),
      ...(this.state.updatedAt !== undefined ? { updatedAt: this.state.updatedAt } : {}),
      ...(this.state.approvedAt !== undefined ? { approvedAt: this.state.approvedAt } : {}),
      revisionCount: this.state.revisionCount,
      ...(this.state.lastFeedback !== undefined ? { lastFeedback: this.state.lastFeedback } : {})
    }
    try {
      atomicWriteUtf8(metaPath, `${JSON.stringify(payload, null, 2)}\n`)
    } catch {
      // Never crash session on plan sidecar I/O error
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.state)
    }
  }

  subscribe(listener: (state: PlanSessionState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState(): PlanSessionState {
    return this.state
  }

  getPlanPath(): string {
    return this.state.planPath
  }

  isActive(): boolean {
    return this.state.active
  }

  rebindSession(nextSessionId: string): PlanSessionState {
    this.state = this.loadStateForSession(nextSessionId)
    this.notify()
    return this.state
  }

  enterPlanMode(options?: {
    readonly title?: string | undefined
    readonly initialContent?: string | undefined
    readonly previousPermissionMode?: AgentPermissionMode | undefined
  }): PlanSessionState {
    const ts = this.now()
    const existingDisk = this.readPlanFromDisk()
    let content = options?.initialContent ?? (existingDisk.length > 0 ? existingDisk : "")
    if (content.trim().length === 0 && options?.title?.trim()) {
      content = `# ${options.title.trim()}\n\n`
    }
    if (content.length > 0 || !fs.existsSync(this.state.planPath)) {
      atomicWriteUtf8(this.state.planPath, content)
    }
    const resolvedTitle = options?.title?.trim() || extractPlanTitle(content) || this.state.title
    this.state = {
      ...this.state,
      active: true,
      status: "drafting",
      content,
      ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
      ...(options?.previousPermissionMode !== undefined
        ? { previousPermissionMode: options.previousPermissionMode }
        : this.state.previousPermissionMode !== undefined
          ? { previousPermissionMode: this.state.previousPermissionMode }
          : {}),
      enteredAt: this.state.enteredAt ?? ts,
      updatedAt: ts
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  writePlan(
    content: string,
    options?: {
      readonly title?: string | undefined
      readonly allowedPrompts?: ReadonlyArray<PlanAllowedPrompt> | undefined
    }
  ): PlanSessionState {
    const ts = this.now()
    atomicWriteUtf8(this.state.planPath, content)
    const resolvedTitle = options?.title?.trim() || extractPlanTitle(content) || this.state.title
    this.state = {
      ...this.state,
      content,
      ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
      ...(options?.allowedPrompts !== undefined
        ? { allowedPrompts: [...options.allowedPrompts] }
        : {}),
      updatedAt: ts
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  readPlanFromDisk(): string {
    if (!fs.existsSync(this.state.planPath)) return this.state.content
    try {
      return fs.readFileSync(this.state.planPath, "utf8")
    } catch {
      return this.state.content
    }
  }

  /**
   * Re-read the Markdown plan file from disk (e.g. after `Ctrl+G` external `$EDITOR` edit).
   */
  reloadFromDisk(): PlanSessionState {
    if (!fs.existsSync(this.state.planPath)) {
      return this.state
    }
    try {
      const diskContent = fs.readFileSync(this.state.planPath, "utf8")
      const extractedTitle = extractPlanTitle(diskContent) ?? this.state.title
      if (diskContent !== this.state.content || extractedTitle !== this.state.title) {
        this.state = {
          ...this.state,
          content: diskContent,
          ...(extractedTitle !== undefined ? { title: extractedTitle } : {}),
          updatedAt: this.now()
        }
        this.persistMeta()
        this.notify()
      }
    } catch {
      // Keep last known content if disk read fails
    }
    return this.state
  }

  requestApproval(options?: {
    readonly content?: string | undefined
    readonly allowedPrompts?: ReadonlyArray<PlanAllowedPrompt> | undefined
  }): PlanSessionState {
    const ts = this.now()
    let content = this.state.content
    if (options?.content !== undefined) {
      content = options.content
      atomicWriteUtf8(this.state.planPath, content)
    } else {
      content = this.readPlanFromDisk()
    }
    const resolvedTitle = extractPlanTitle(content) ?? this.state.title
    this.state = {
      ...this.state,
      active: true,
      status: "awaiting_approval",
      content,
      ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
      ...(options?.allowedPrompts !== undefined
        ? { allowedPrompts: [...options.allowedPrompts] }
        : {}),
      updatedAt: ts
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  approvePlan(options?: { readonly feedback?: string | undefined }): PlanSessionState {
    const ts = this.now()
    const fb = options?.feedback?.trim()
    this.state = {
      ...this.state,
      active: false,
      status: "approved",
      approvedAt: ts,
      updatedAt: ts,
      ...(fb && fb.length > 0 ? { lastFeedback: fb } : {})
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  rejectPlan(feedback?: string, options?: { readonly cancelPlanMode?: boolean | undefined }): PlanSessionState {
    const ts = this.now()
    const fb = feedback?.trim()
    const cancel = options?.cancelPlanMode === true
    this.state = {
      ...this.state,
      active: !cancel,
      status: cancel ? "rejected" : "drafting",
      revisionCount: this.state.revisionCount + 1,
      updatedAt: ts,
      ...(fb && fb.length > 0 ? { lastFeedback: fb } : {})
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  exitPlanMode(): PlanSessionState {
    const ts = this.now()
    this.state = {
      ...this.state,
      active: false,
      status: "inactive",
      updatedAt: ts
    }
    this.persistMeta()
    this.notify()
    return this.state
  }

  /**
   * Shape compatible with `AttachmentPlanModeState` (`src/chat/attachments.ts`)
   * for mid-turn plan reminders & post-compaction restoration.
   */
  toAttachmentPlanModeState(): {
    readonly active: boolean
    readonly planPath: string
    readonly summary?: string | undefined
  } {
    const summary = this.state.title
      ? `${this.state.title} (${this.state.status})`
      : this.state.content.trim().length > 0
        ? `Plan file (${this.state.content.split(/\r?\n/).length} lines, ${this.state.status})`
        : undefined
    return {
      active: this.state.active,
      planPath: this.state.planPath,
      ...(summary !== undefined ? { summary } : {})
    }
  }
}
