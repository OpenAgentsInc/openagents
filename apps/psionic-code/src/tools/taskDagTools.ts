/**
 * Layer 3 — Multi-agent persistent Task DAG board (`task_create`, `task_update`,
 * `task_get`, `task_list`) and structured output tool (`synthetic_output`) for
 * Psionic Code v0.2 (`R2-28`).
 *
 * Persists task boards atomically under:
 *   `<homeDir>/.openagents/psionic-code/tasks/<boardId>/board.json`
 * (or an explicit `dir` override) with bidirectional `blocks`/`blockedBy` edges,
 * strict cycle rejection, status transitions, owner assignment, and shallow
 * metadata merging.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const TASK_CREATE_TOOL_NAME = "task_create" as const
export const TASK_UPDATE_TOOL_NAME = "task_update" as const
export const TASK_GET_TOOL_NAME = "task_get" as const
export const TASK_LIST_TOOL_NAME = "task_list" as const
export const SYNTHETIC_OUTPUT_TOOL_NAME = "synthetic_output" as const

export const TaskDagStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "deleted"
])
export type TaskDagStatus = typeof TaskDagStatusSchema.Type

export const TaskDagItemSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  subject: Schema.NonEmptyString,
  description: Schema.String,
  activeForm: Schema.optionalKey(Schema.String),
  status: TaskDagStatusSchema,
  owner: Schema.optionalKey(Schema.String),
  blocks: Schema.Array(Schema.String),
  blockedBy: Schema.Array(Schema.String),
  metadata: Schema.Record(Schema.String, Schema.Unknown),
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type TaskDagItem = typeof TaskDagItemSchema.Type

const TaskDagBoardFileSchema = Schema.Struct({
  version: Schema.Number,
  boardId: Schema.String,
  nextId: Schema.Number,
  updatedAt: Schema.String,
  tasks: Schema.Array(TaskDagItemSchema)
})
type TaskDagBoardFile = typeof TaskDagBoardFileSchema.Type
const TaskDagBoardFileJson = Schema.fromJsonString(TaskDagBoardFileSchema)

export interface TaskDagSummaryItem {
  readonly id: string
  readonly subject: string
  readonly status: TaskDagStatus
  readonly owner?: string | undefined
  readonly activeForm?: string | undefined
  readonly blocks: ReadonlyArray<string>
  readonly blockedBy: ReadonlyArray<string>
  readonly openBlockedBy: ReadonlyArray<string>
}

export interface TaskDagStoreOptions {
  /** Logical board / team / session identifier (default: `"default"`). */
  readonly boardId?: string | undefined
  /** Explicit directory where `board.json` is stored (overrides `homeDir` + `boardId`). */
  readonly dir?: string | undefined
  /** Alias for `dir` (`options.dir ?? options.boardDir`). */
  readonly boardDir?: string | undefined
  /** Home directory override for tests (default: `os.homedir()`). */
  readonly homeDir?: string | undefined
  /** Optional deterministic clock for tests. */
  readonly now?: (() => Date) | undefined
  /** Optional lifecycle callbacks for hook integration (`TaskCreated`, `TaskCompleted`). */
  readonly onTaskCreated?: ((task: TaskDagItem) => void | Promise<void>) | undefined
  readonly onTaskUpdated?: ((task: TaskDagItem, previous: TaskDagItem) => void | Promise<void>) | undefined
  readonly onTaskCompleted?: ((task: TaskDagItem) => void | Promise<void>) | undefined
}

export interface CreateTaskDagInput {
  readonly subject: string
  readonly description?: string | undefined
  readonly activeForm?: string | undefined
  readonly owner?: string | undefined
  readonly blocks?: ReadonlyArray<string> | undefined
  readonly blockedBy?: ReadonlyArray<string> | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface UpdateTaskDagInput {
  readonly taskId: string
  readonly subject?: string | undefined
  readonly description?: string | undefined
  readonly activeForm?: string | null | undefined
  readonly status?: TaskDagStatus | undefined
  readonly owner?: string | null | undefined
  readonly addBlocks?: ReadonlyArray<string> | undefined
  readonly removeBlocks?: ReadonlyArray<string> | undefined
  readonly addBlockedBy?: ReadonlyArray<string> | undefined
  readonly removeBlockedBy?: ReadonlyArray<string> | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface ListTaskDagOptions {
  readonly includeDeleted?: boolean | undefined
  readonly status?: TaskDagStatus | undefined
  readonly owner?: string | undefined
}

const VALID_BOARD_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/

export function sanitizeTaskBoardId(raw: string | undefined): string {
  const trimmed = (raw ?? "default").trim()
  if (trimmed.length === 0) return "default"
  if (VALID_BOARD_ID_RE.test(trimmed) && trimmed !== "." && trimmed !== "..") {
    return trimmed
  }
  const cleaned = trimmed.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64)
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "default"
}

export function resolveTaskBoardDir(options: {
  readonly boardId?: string | undefined
  readonly dir?: string | undefined
  readonly boardDir?: string | undefined
  readonly homeDir?: string | undefined
} = {}): string {
  const explicitDir =
    options.dir && options.dir.trim().length > 0 ? options.dir : options.boardDir
  if (explicitDir && explicitDir.trim().length > 0) {
    return path.resolve(explicitDir.trim())
  }
  const homeDir = options.homeDir ?? os.homedir()
  const boardId = sanitizeTaskBoardId(options.boardId)
  return path.join(homeDir, ".openagents", "psionic-code", "tasks", boardId)
}

function dedupeIds(ids: ReadonlyArray<string>): Array<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of ids) {
    const id = raw.trim()
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function atomicWriteJson(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  fs.writeFileSync(tmpPath, `${content}\n`, "utf8")
  fs.renameSync(tmpPath, filePath)
}

/**
 * Check if adding directed dependency edge `blockerId -> blockedId` (meaning
 * `blockerId` blocks `blockedId`) would introduce a cycle in the current task map.
 */
export function wouldCreateTaskCycle(
  tasks: ReadonlyMap<string, TaskDagItem>,
  blockerId: string,
  blockedId: string
): boolean {
  if (blockerId === blockedId) return true
  // A cycle forms if `blockerId` is reachable from `blockedId` via `blocks` edges.
  const visited = new Set<string>()
  const stack: Array<string> = [blockedId]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === blockerId) return true
    if (visited.has(current)) continue
    visited.add(current)
    const node = tasks.get(current)
    if (!node || node.status === "deleted") continue
    for (const next of node.blocks) {
      if (!visited.has(next)) {
        stack.push(next)
      }
    }
  }
  return false
}

function mergeMetadata(
  existing: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>> | undefined
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing }
  if (!patch) return merged
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key]
    } else if (value !== undefined) {
      merged[key] = value
    }
  }
  return merged
}

/**
 * Persistent, cycle-checked multi-agent Task DAG store.
 */
export class TaskDagStore {
  readonly boardId: string
  readonly boardDir: string
  readonly boardFilePath: string
  private readonly now: () => Date
  private readonly onTaskCreated?: ((task: TaskDagItem) => void | Promise<void>) | undefined
  private readonly onTaskUpdated?:
    | ((task: TaskDagItem, previous: TaskDagItem) => void | Promise<void>)
    | undefined
  private readonly onTaskCompleted?: ((task: TaskDagItem) => void | Promise<void>) | undefined
  private nextId = 1
  private tasks = new Map<string, TaskDagItem>()

  constructor(options: TaskDagStoreOptions = {}) {
    this.boardId = sanitizeTaskBoardId(options.boardId)
    this.boardDir = resolveTaskBoardDir(options)
    this.boardFilePath = path.join(this.boardDir, "board.json")
    this.now = options.now ?? (() => new Date())
    this.onTaskCreated = options.onTaskCreated
    this.onTaskUpdated = options.onTaskUpdated
    this.onTaskCompleted = options.onTaskCompleted
    this.reload()
  }

  reload(): void {
    this.tasks.clear()
    this.nextId = 1
    if (!fs.existsSync(this.boardFilePath)) return
    try {
      const raw = fs.readFileSync(this.boardFilePath, "utf8")
      const decoded = Schema.decodeOption(TaskDagBoardFileJson)(raw)
      if (Option.isNone(decoded)) return
      const data = decoded.value
      this.nextId = Math.max(1, Math.floor(data.nextId))
      for (const item of data.tasks) {
        this.tasks.set(item.id, item)
        const numeric = Number.parseInt(item.id, 10)
        if (Number.isInteger(numeric) && numeric >= this.nextId) {
          this.nextId = numeric + 1
        }
      }
    } catch {
      // Corrupt or unreadable file — start clean without crashing the session.
    }
  }

  private persist(): void {
    const payload: TaskDagBoardFile = {
      version: 1,
      boardId: this.boardId,
      nextId: this.nextId,
      updatedAt: this.now().toISOString(),
      tasks: [...this.tasks.values()]
    }
    atomicWriteJson(this.boardFilePath, JSON.stringify(payload, null, 2))
  }

  get(taskId: string): TaskDagItem | undefined {
    this.reload()
    return this.tasks.get(taskId.trim())
  }

  list(options: ListTaskDagOptions = {}): ReadonlyArray<TaskDagSummaryItem> {
    this.reload()
    const summaries: Array<TaskDagSummaryItem> = []
    for (const task of this.tasks.values()) {
      if (!options.includeDeleted && task.status === "deleted") continue
      if (options.status && task.status !== options.status) continue
      if (options.owner !== undefined && task.owner !== options.owner) continue
      const openBlockedBy = task.blockedBy.filter((depId) => {
        const dep = this.tasks.get(depId)
        return dep !== undefined && dep.status !== "completed" && dep.status !== "deleted"
      })
      summaries.push({
        id: task.id,
        subject: task.subject,
        status: task.status,
        ...(task.owner !== undefined ? { owner: task.owner } : {}),
        ...(task.activeForm !== undefined ? { activeForm: task.activeForm } : {}),
        blocks: [...task.blocks],
        blockedBy: [...task.blockedBy],
        openBlockedBy
      })
    }
    return summaries
  }

  async create(input: CreateTaskDagInput): Promise<TaskDagItem> {
    this.reload()
    const subject = input.subject.trim()
    if (subject.length === 0) {
      throw new Error("Task subject must be a non-empty string.")
    }
    const id = String(this.nextId)
    const nowIso = this.now().toISOString()

    const blocks = dedupeIds(input.blocks ?? [])
    const blockedBy = dedupeIds(input.blockedBy ?? [])

    for (const targetId of blocks) {
      const target = this.tasks.get(targetId)
      if (!target || target.status === "deleted") {
        throw new Error(`Cannot add blocks edge to unknown or deleted task "${targetId}".`)
      }
    }
    for (const depId of blockedBy) {
      const dep = this.tasks.get(depId)
      if (!dep || dep.status === "deleted") {
        throw new Error(`Cannot add blockedBy edge from unknown or deleted task "${depId}".`)
      }
    }

    // Check cycle before mutating any edges:
    // If any `dep` in `blockedBy` is reachable from any `target` in `blocks`, adding `id` creates a cycle.
    for (const depId of blockedBy) {
      for (const targetId of blocks) {
        if (depId === targetId || wouldCreateTaskCycle(this.tasks, depId, targetId)) {
          throw new Error(
            `Dependency cycle detected: task "${id}" cannot both be blocked by "${depId}" and block "${targetId}".`
          )
        }
      }
    }

    const created: TaskDagItem = {
      id,
      subject,
      description: input.description ?? "",
      ...(input.activeForm?.trim() ? { activeForm: input.activeForm.trim() } : {}),
      status: "pending",
      ...(input.owner?.trim() ? { owner: input.owner.trim() } : {}),
      blocks,
      blockedBy,
      metadata: mergeMetadata({}, input.metadata),
      createdAt: nowIso,
      updatedAt: nowIso
    }

    this.nextId += 1
    this.tasks.set(id, created)

    // Maintain bidirectional invariants on referenced tasks
    for (const targetId of blocks) {
      const target = this.tasks.get(targetId)!
      if (!target.blockedBy.includes(id)) {
        this.tasks.set(targetId, {
          ...target,
          blockedBy: [...target.blockedBy, id],
          updatedAt: nowIso
        })
      }
    }
    for (const depId of blockedBy) {
      const dep = this.tasks.get(depId)!
      if (!dep.blocks.includes(id)) {
        this.tasks.set(depId, {
          ...dep,
          blocks: [...dep.blocks, id],
          updatedAt: nowIso
        })
      }
    }

    this.persist()
    await this.onTaskCreated?.(created)
    return created
  }

  async update(input: UpdateTaskDagInput): Promise<TaskDagItem> {
    this.reload()
    const taskId = input.taskId.trim()
    const existing = this.tasks.get(taskId)
    if (!existing) {
      throw new Error(`Task "${taskId}" not found.`)
    }
    if (existing.status === "deleted" && input.status !== "deleted") {
      throw new Error(`Task "${taskId}" has been deleted and cannot be modified.`)
    }

    const nowIso = this.now().toISOString()
    const nextSubject = input.subject !== undefined ? input.subject.trim() : existing.subject
    if (nextSubject.length === 0) {
      throw new Error("Task subject cannot be empty.")
    }
    const nextDescription = input.description !== undefined ? input.description : existing.description
    const nextStatus: TaskDagStatus = input.status ?? existing.status

    const nextActiveForm =
      input.activeForm === null
        ? undefined
        : input.activeForm !== undefined
          ? input.activeForm.trim() || undefined
          : existing.activeForm

    const nextOwner =
      input.owner === null
        ? undefined
        : input.owner !== undefined
          ? input.owner.trim() || undefined
          : existing.owner

    // Work on a cloned candidate map so any validation/cycle failure leaves store untouched.
    const candidateMap = new Map<string, TaskDagItem>(this.tasks)
    let nextBlocks = [...existing.blocks]
    let nextBlockedBy = [...existing.blockedBy]

    const addBlocks = dedupeIds(input.addBlocks ?? [])
    const removeBlocks = new Set(dedupeIds(input.removeBlocks ?? []))
    const addBlockedBy = dedupeIds(input.addBlockedBy ?? [])
    const removeBlockedBy = new Set(dedupeIds(input.removeBlockedBy ?? []))

    // Apply removals first
    if (removeBlocks.size > 0) {
      nextBlocks = nextBlocks.filter((id) => !removeBlocks.has(id))
      for (const targetId of removeBlocks) {
        const target = candidateMap.get(targetId)
        if (target) {
          candidateMap.set(targetId, {
            ...target,
            blockedBy: target.blockedBy.filter((id) => id !== taskId),
            updatedAt: nowIso
          })
        }
      }
    }
    if (removeBlockedBy.size > 0) {
      nextBlockedBy = nextBlockedBy.filter((id) => !removeBlockedBy.has(id))
      for (const depId of removeBlockedBy) {
        const dep = candidateMap.get(depId)
        if (dep) {
          candidateMap.set(depId, {
            ...dep,
            blocks: dep.blocks.filter((id) => id !== taskId),
            updatedAt: nowIso
          })
        }
      }
    }

    // Update current node in candidateMap before cycle checks
    candidateMap.set(taskId, {
      ...existing,
      blocks: nextBlocks,
      blockedBy: nextBlockedBy
    })

    // Validate & apply addBlocks (`taskId` blocks `targetId`)
    for (const targetId of addBlocks) {
      if (targetId === taskId) {
        throw new Error(`Dependency cycle detected: task "${taskId}" cannot block itself.`)
      }
      const target = candidateMap.get(targetId)
      if (!target || target.status === "deleted") {
        throw new Error(`Cannot add blocks edge to unknown or deleted task "${targetId}".`)
      }
      if (wouldCreateTaskCycle(candidateMap, taskId, targetId)) {
        throw new Error(
          `Dependency cycle detected: adding "${taskId}" -> "${targetId}" creates a circular dependency.`
        )
      }
      if (!nextBlocks.includes(targetId)) {
        nextBlocks.push(targetId)
      }
      if (!target.blockedBy.includes(taskId)) {
        candidateMap.set(targetId, {
          ...target,
          blockedBy: [...target.blockedBy, taskId],
          updatedAt: nowIso
        })
      }
      candidateMap.set(taskId, {
        ...candidateMap.get(taskId)!,
        blocks: [...nextBlocks]
      })
    }

    // Validate & apply addBlockedBy (`depId` blocks `taskId`)
    for (const depId of addBlockedBy) {
      if (depId === taskId) {
        throw new Error(`Dependency cycle detected: task "${taskId}" cannot be blocked by itself.`)
      }
      const dep = candidateMap.get(depId)
      if (!dep || dep.status === "deleted") {
        throw new Error(`Cannot add blockedBy edge from unknown or deleted task "${depId}".`)
      }
      if (wouldCreateTaskCycle(candidateMap, depId, taskId)) {
        throw new Error(
          `Dependency cycle detected: adding "${depId}" -> "${taskId}" creates a circular dependency.`
        )
      }
      if (!nextBlockedBy.includes(depId)) {
        nextBlockedBy.push(depId)
      }
      if (!dep.blocks.includes(taskId)) {
        candidateMap.set(depId, {
          ...dep,
          blocks: [...dep.blocks, taskId],
          updatedAt: nowIso
        })
      }
      candidateMap.set(taskId, {
        ...candidateMap.get(taskId)!,
        blockedBy: [...nextBlockedBy]
      })
    }

    // If transitioning to deleted, detach all reciprocal edges cleanly
    if (nextStatus === "deleted") {
      for (const targetId of nextBlocks) {
        const target = candidateMap.get(targetId)
        if (target) {
          candidateMap.set(targetId, {
            ...target,
            blockedBy: target.blockedBy.filter((id) => id !== taskId),
            updatedAt: nowIso
          })
        }
      }
      for (const depId of nextBlockedBy) {
        const dep = candidateMap.get(depId)
        if (dep) {
          candidateMap.set(depId, {
            ...dep,
            blocks: dep.blocks.filter((id) => id !== taskId),
            updatedAt: nowIso
          })
        }
      }
      nextBlocks = []
      nextBlockedBy = []
    }

    const updated: TaskDagItem = {
      id: existing.id,
      subject: nextSubject,
      description: nextDescription,
      ...(nextActiveForm !== undefined ? { activeForm: nextActiveForm } : {}),
      status: nextStatus,
      ...(nextOwner !== undefined ? { owner: nextOwner } : {}),
      blocks: nextBlocks,
      blockedBy: nextBlockedBy,
      metadata: mergeMetadata(existing.metadata, input.metadata),
      createdAt: existing.createdAt,
      updatedAt: nowIso
    }

    candidateMap.set(taskId, updated)
    this.tasks = candidateMap
    this.persist()

    await this.onTaskUpdated?.(updated, existing)
    if (existing.status !== "completed" && updated.status === "completed") {
      await this.onTaskCompleted?.(updated)
    }
    return updated
  }
}

// --- Tool Argument Schemas ---

const TaskCreateArgsSchema = Schema.Struct({
  subject: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  activeForm: Schema.optionalKey(Schema.String),
  active_form: Schema.optionalKey(Schema.String),
  owner: Schema.optionalKey(Schema.String),
  blocks: Schema.optionalKey(Schema.Array(Schema.String)),
  blockedBy: Schema.optionalKey(Schema.Array(Schema.String)),
  blocked_by: Schema.optionalKey(Schema.Array(Schema.String)),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
})
const TaskCreateArgsJson = Schema.fromJsonString(TaskCreateArgsSchema)

const TaskUpdateArgsSchema = Schema.Struct({
  taskId: Schema.optionalKey(Schema.NonEmptyString),
  task_id: Schema.optionalKey(Schema.NonEmptyString),
  id: Schema.optionalKey(Schema.NonEmptyString),
  subject: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  activeForm: Schema.optionalKey(Schema.NullOr(Schema.String)),
  active_form: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(TaskDagStatusSchema),
  owner: Schema.optionalKey(Schema.NullOr(Schema.String)),
  addBlocks: Schema.optionalKey(Schema.Array(Schema.String)),
  add_blocks: Schema.optionalKey(Schema.Array(Schema.String)),
  removeBlocks: Schema.optionalKey(Schema.Array(Schema.String)),
  remove_blocks: Schema.optionalKey(Schema.Array(Schema.String)),
  addBlockedBy: Schema.optionalKey(Schema.Array(Schema.String)),
  add_blocked_by: Schema.optionalKey(Schema.Array(Schema.String)),
  removeBlockedBy: Schema.optionalKey(Schema.Array(Schema.String)),
  remove_blocked_by: Schema.optionalKey(Schema.Array(Schema.String)),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
})
const TaskUpdateArgsJson = Schema.fromJsonString(TaskUpdateArgsSchema)

const TaskGetArgsSchema = Schema.Struct({
  taskId: Schema.optionalKey(Schema.NonEmptyString),
  task_id: Schema.optionalKey(Schema.NonEmptyString),
  id: Schema.optionalKey(Schema.NonEmptyString)
})
const TaskGetArgsJson = Schema.fromJsonString(TaskGetArgsSchema)

const TaskListArgsSchema = Schema.Struct({
  includeDeleted: Schema.optionalKey(Schema.Boolean),
  include_deleted: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(TaskDagStatusSchema),
  owner: Schema.optionalKey(Schema.String)
})
const TaskListArgsJson = Schema.fromJsonString(TaskListArgsSchema)

export function createTaskCreateTool(store: TaskDagStore): WorkspaceTool {
  return {
    name: TASK_CREATE_TOOL_NAME,
    description:
      "Create a persistent task on the multi-agent Task DAG board with optional dependency edges (`blocks`/`blockedBy`), owner, activeForm spinner text, and metadata.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        subject: {
          type: "string",
          description: "Brief imperative task title (e.g., 'Implement auth middleware')."
        },
        description: {
          type: "string",
          description: "Detailed task specification, context, and acceptance criteria."
        },
        activeForm: {
          type: "string",
          description: "Present-continuous progress label shown while in_progress (e.g., 'Implementing auth middleware')."
        },
        owner: {
          type: "string",
          description: "Optional agent or teammate name assigned to this task."
        },
        blocks: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs that cannot start until this task completes."
        },
        blockedBy: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs that must complete before this task can start."
        },
        metadata: {
          type: "object",
          description: "Optional arbitrary key-value metadata attached to the task."
        }
      },
      required: ["subject"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TaskCreateArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `task_create` arguments: required non-empty `subject`." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskCreateArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.subject.trim().slice(0, 60)
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(TaskCreateArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `task_create` arguments. Required: `subject` (non-empty string)."
          }
        }
        const args = decoded.value
        try {
          const task = await store.create({
            subject: args.subject,
            description: args.description,
            activeForm: args.activeForm ?? args.active_form,
            owner: args.owner,
            blocks: args.blocks,
            blockedBy: args.blockedBy ?? args.blocked_by,
            metadata: args.metadata
          })
          return {
            ok: true,
            mutated: true,
            preview: `created task #${task.id}: ${task.subject}`,
            content: JSON.stringify({ ok: true, task }, null, 2)
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: message.slice(0, 80),
            content: JSON.stringify({ ok: false, error: message }, null, 2)
          }
        }
      })
  }
}

export function createTaskUpdateTool(store: TaskDagStore): WorkspaceTool {
  return {
    name: TASK_UPDATE_TOOL_NAME,
    description:
      "Update a task on the multi-agent Task DAG board: transition status (`pending`, `in_progress`, `completed`, `deleted`), assign owner, merge metadata (set key to `null` to delete), or add/remove cycle-checked `blocks`/`blockedBy` edges.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "ID of the task to update." },
        subject: { type: "string", description: "New subject title." },
        description: { type: "string", description: "New detailed description." },
        activeForm: { type: "string", description: "New present-continuous progress label." },
        status: {
          type: "string",
          enum: ["pending", "in_progress", "completed", "deleted"],
          description: "New task status."
        },
        owner: { type: "string", description: "New owner agent name (or null to clear)." },
        addBlocks: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs this task now blocks (cycle-checked)."
        },
        removeBlocks: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs to remove from `blocks`."
        },
        addBlockedBy: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs that now block this task (cycle-checked)."
        },
        removeBlockedBy: {
          type: "array",
          items: { type: "string" },
          description: "Task IDs to remove from `blockedBy`."
        },
        metadata: {
          type: "object",
          description: "Metadata keys to merge into the task (`null` deletes a key)."
        }
      },
      required: ["taskId"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TaskUpdateArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `task_update` arguments." }
      }
      const id = decoded.value.taskId ?? decoded.value.task_id ?? decoded.value.id
      if (!id) {
        return { ok: false, error: "Invalid `task_update` arguments: `taskId` is required." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskUpdateArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const id = decoded.value.taskId ?? decoded.value.task_id ?? decoded.value.id ?? ""
      const status = decoded.value.status ? ` -> ${decoded.value.status}` : ""
      return `#${id}${status}`
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        const decoded = Schema.decodeOption(TaskUpdateArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `task_update` arguments. Required: `taskId`."
          }
        }
        const args = decoded.value
        const taskId = args.taskId ?? args.task_id ?? args.id
        if (!taskId) {
          return {
            ok: false,
            preview: "missing taskId",
            content: "Invalid `task_update` arguments: `taskId` is required."
          }
        }
        try {
          const task = await store.update({
            taskId,
            subject: args.subject,
            description: args.description,
            activeForm: args.activeForm !== undefined ? args.activeForm : args.active_form,
            status: args.status,
            owner: args.owner,
            addBlocks: args.addBlocks ?? args.add_blocks,
            removeBlocks: args.removeBlocks ?? args.remove_blocks,
            addBlockedBy: args.addBlockedBy ?? args.add_blocked_by,
            removeBlockedBy: args.removeBlockedBy ?? args.remove_blocked_by,
            metadata: args.metadata
          })
          return {
            ok: true,
            mutated: true,
            preview: `updated task #${task.id} (${task.status})`,
            content: JSON.stringify({ ok: true, task }, null, 2)
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: message.slice(0, 80),
            content: JSON.stringify({ ok: false, error: message }, null, 2)
          }
        }
      })
  }
}

export function createTaskGetTool(store: TaskDagStore): WorkspaceTool {
  return {
    name: TASK_GET_TOOL_NAME,
    description:
      "Retrieve the full details of a single task from the multi-agent Task DAG board by `taskId`, including description, dependency edges, owner, and metadata.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "ID of the task to retrieve." }
      },
      required: ["taskId"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TaskGetArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `task_get` arguments: `taskId` is required." }
      }
      const id = decoded.value.taskId ?? decoded.value.task_id ?? decoded.value.id
      if (!id) {
        return { ok: false, error: "Invalid `task_get` arguments: `taskId` is required." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskGetArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const id = decoded.value.taskId ?? decoded.value.task_id ?? decoded.value.id ?? ""
      return id ? `#${id}` : ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(TaskGetArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `task_get` arguments: `taskId` is required."
          }
        }
        const taskId = decoded.value.taskId ?? decoded.value.task_id ?? decoded.value.id
        if (!taskId) {
          return {
            ok: false,
            preview: "missing taskId",
            content: "Invalid `task_get` arguments: `taskId` is required."
          }
        }
        const task = store.get(taskId)
        if (!task) {
          return {
            ok: false,
            preview: `task #${taskId} not found`,
            content: JSON.stringify({ ok: false, error: `Task "${taskId}" not found.` }, null, 2)
          }
        }
        return {
          ok: true,
          preview: `#${task.id} [${task.status}] ${task.subject}`,
          content: JSON.stringify({ ok: true, task }, null, 2)
        }
      })
  }
}

export function createTaskListTool(store: TaskDagStore): WorkspaceTool {
  return {
    name: TASK_LIST_TOOL_NAME,
    description:
      "List all tasks on the multi-agent Task DAG board with status, owner, dependency edges, and unresolved (`openBlockedBy`) blockers.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["pending", "in_progress", "completed", "deleted"],
          description: "Optional status filter."
        },
        owner: { type: "string", description: "Optional owner filter." },
        includeDeleted: {
          type: "boolean",
          description: "Include deleted tasks (default: false)."
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      if (input === undefined || input === null) return { ok: true }
      const decoded = Schema.decodeUnknownOption(TaskListArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return { ok: false, error: "Invalid `task_list` arguments." }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskListArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const parts: Array<string> = []
      if (decoded.value.status) parts.push(`status=${decoded.value.status}`)
      if (decoded.value.owner) parts.push(`owner=${decoded.value.owner}`)
      return parts.join(" ")
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(TaskListArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid `task_list` arguments."
          }
        }
        const args = decoded.value
        const tasks = store.list({
          includeDeleted: args.includeDeleted ?? args.include_deleted ?? false,
          status: args.status,
          owner: args.owner
        })
        return {
          ok: true,
          preview: `${tasks.length} task${tasks.length === 1 ? "" : "s"}`,
          content: JSON.stringify(
            {
              ok: true,
              boardId: store.boardId,
              count: tasks.length,
              tasks
            },
            null,
            2
          )
        }
      })
  }
}

export function createTaskDagTools(store: TaskDagStore): ReadonlyArray<WorkspaceTool> {
  return [
    createTaskCreateTool(store),
    createTaskUpdateTool(store),
    createTaskGetTool(store),
    createTaskListTool(store)
  ]
}

// --- Synthetic Output Structured JSON Tool (`synthetic_output`) ---

export type JsonSchemaObject = Readonly<Record<string, unknown>>

export interface JsonSchemaValidationResult {
  readonly ok: boolean
  readonly errors: ReadonlyArray<string>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function matchesJsonType(value: unknown, expected: string): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string"
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
    case "boolean":
      return typeof value === "boolean"
    case "null":
      return value === null
    case "array":
      return Array.isArray(value)
    case "object":
      return isPlainObject(value)
    default:
      return true
  }
}

function validateValueAgainstSchema(
  value: unknown,
  schema: JsonSchemaObject,
  pathStr: string,
  errors: Array<string>
): void {
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema["const"])) {
    errors.push(`${pathStr}: must equal ${JSON.stringify(schema["const"])}`)
    return
  }

  if (Array.isArray(schema["enum"])) {
    const matched = schema["enum"].some((item) => JSON.stringify(item) === JSON.stringify(value))
    if (!matched) {
      errors.push(`${pathStr}: must be one of ${JSON.stringify(schema["enum"])}`)
    }
  }

  const rawType = schema["type"]
  if (typeof rawType === "string") {
    if (!matchesJsonType(value, rawType)) {
      errors.push(`${pathStr}: expected ${rawType}`)
      return
    }
  } else if (Array.isArray(rawType)) {
    const types = rawType.filter((entry): entry is string => typeof entry === "string")
    if (types.length > 0 && !types.some((entry) => matchesJsonType(value, entry))) {
      errors.push(`${pathStr}: expected one of ${types.join("|")}`)
      return
    }
  }

  if (typeof value === "string") {
    const minLength = schema["minLength"]
    if (typeof minLength === "number" && value.length < minLength) {
      errors.push(`${pathStr}: string length ${value.length} < minLength ${minLength}`)
    }
    const maxLength = schema["maxLength"]
    if (typeof maxLength === "number" && value.length > maxLength) {
      errors.push(`${pathStr}: string length ${value.length} > maxLength ${maxLength}`)
    }
    const pattern = schema["pattern"]
    if (typeof pattern === "string") {
      try {
        if (!new RegExp(pattern).test(value)) {
          errors.push(`${pathStr}: string does not match pattern /${pattern}/`)
        }
      } catch {
        // Ignore invalid user regex
      }
    }
  }

  if (typeof value === "number") {
    const minimum = schema["minimum"]
    if (typeof minimum === "number" && value < minimum) {
      errors.push(`${pathStr}: ${value} < minimum ${minimum}`)
    }
    const maximum = schema["maximum"]
    if (typeof maximum === "number" && value > maximum) {
      errors.push(`${pathStr}: ${value} > maximum ${maximum}`)
    }
  }

  if (Array.isArray(value)) {
    const minItems = schema["minItems"]
    if (typeof minItems === "number" && value.length < minItems) {
      errors.push(`${pathStr}: array length ${value.length} < minItems ${minItems}`)
    }
    const maxItems = schema["maxItems"]
    if (typeof maxItems === "number" && value.length > maxItems) {
      errors.push(`${pathStr}: array length ${value.length} > maxItems ${maxItems}`)
    }
    if (isPlainObject(schema["items"])) {
      const itemSchema = schema["items"]
      for (let i = 0; i < value.length; i += 1) {
        validateValueAgainstSchema(value[i], itemSchema, `${pathStr}[${i}]`, errors)
      }
    }
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema["properties"]) ? schema["properties"] : undefined
    const required = Array.isArray(schema["required"])
      ? schema["required"].filter((entry): entry is string => typeof entry === "string")
      : []

    for (const reqKey of required) {
      if (!(reqKey in value) || value[reqKey] === undefined) {
        errors.push(`${pathStr}.${reqKey}: required property missing`)
      }
    }

    for (const [key, propVal] of Object.entries(value)) {
      const propSchema = properties && isPlainObject(properties[key]) ? properties[key] : undefined
      if (propSchema) {
        validateValueAgainstSchema(propVal, propSchema, `${pathStr}.${key}`, errors)
      } else if (schema["additionalProperties"] === false) {
        errors.push(`${pathStr}.${key}: additional property is not allowed`)
      } else if (isPlainObject(schema["additionalProperties"])) {
        validateValueAgainstSchema(
          propVal,
          schema["additionalProperties"],
          `${pathStr}.${key}`,
          errors
        )
      }
    }
  }

  if (Array.isArray(schema["allOf"])) {
    for (const branch of schema["allOf"]) {
      if (isPlainObject(branch)) {
        validateValueAgainstSchema(value, branch, pathStr, errors)
      }
    }
  }

  if (Array.isArray(schema["anyOf"])) {
    const branches = schema["anyOf"].filter(isPlainObject)
    if (branches.length > 0) {
      const anyPassed = branches.some((branch) => {
        const subErrors: Array<string> = []
        validateValueAgainstSchema(value, branch, pathStr, subErrors)
        return subErrors.length === 0
      })
      if (!anyPassed) {
        errors.push(`${pathStr}: does not satisfy anyOf schema branches`)
      }
    }
  }

  if (Array.isArray(schema["oneOf"])) {
    const branches = schema["oneOf"].filter(isPlainObject)
    if (branches.length > 0) {
      let passedCount = 0
      for (const branch of branches) {
        const subErrors: Array<string> = []
        validateValueAgainstSchema(value, branch, pathStr, subErrors)
        if (subErrors.length === 0) passedCount += 1
      }
      if (passedCount !== 1) {
        errors.push(`${pathStr}: expected exactly 1 oneOf match, got ${passedCount}`)
      }
    }
  }
}

export function validateJsonAgainstSchema(
  value: unknown,
  schema: JsonSchemaObject
): JsonSchemaValidationResult {
  const errors: Array<string> = []
  validateValueAgainstSchema(value, schema, "$", errors)
  return { ok: errors.length === 0, errors }
}

export interface SyntheticOutputToolOptions {
  /** JSON Schema enforcing the structured output payload. */
  readonly schema: JsonSchemaObject
  /** Optional custom description appended to the tool prompt. */
  readonly description?: string | undefined
  /** Invoked whenever valid structured output is submitted via `synthetic_output`. */
  readonly onStructuredOutput?: ((payload: unknown) => void | Promise<void>) | undefined
}

export interface SyntheticOutputWorkspaceTool extends WorkspaceTool {
  readonly getLastValidatedOutput: () => unknown
  readonly resetValidatedOutput: () => void
}

/**
 * Create a `synthetic_output` tool that validates the model's structured JSON
 * output directly against a caller-supplied JSON Schema (e.g. headless `--json-schema`),
 * returning clear per-field validation errors if invalid so the model can self-correct
 * without post-hoc repair rounds.
 */
export function createSyntheticOutputTool(
  options: SyntheticOutputToolOptions
): SyntheticOutputWorkspaceTool {
  let lastValidated: unknown = undefined

  const schemaProps = isPlainObject(options.schema["properties"])
    ? (options.schema["properties"] as Record<string, { readonly type: "string" | "number" | "integer" | "boolean" | "array" | "object"; readonly description?: string }>)
    : {
        data: {
          type: "object" as const,
          description: "Structured JSON output matching the configured schema."
        }
      }

  const schemaRequired = Array.isArray(options.schema["required"])
    ? options.schema["required"].filter((entry): entry is string => typeof entry === "string")
    : []

  return {
    name: SYNTHETIC_OUTPUT_TOOL_NAME,
    description:
      options.description ??
      "Return the final structured JSON output strictly matching the required JSON Schema. Call this tool once you have the complete, verified answer.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: schemaProps,
      required: schemaRequired,
      ...(options.schema["additionalProperties"] === false
        ? { additionalProperties: false }
        : {})
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const check = validateJsonAgainstSchema(input, options.schema)
      if (!check.ok) {
        return { ok: false, error: `Schema validation failed: ${check.errors.join("; ")}` }
      }
      return { ok: true }
    },
    summarizeArgs: () => "structured output",
    getLastValidatedOutput: () => lastValidated,
    resetValidatedOutput: () => {
      lastValidated = undefined
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(async () => {
        let parsed: unknown
        try {
          parsed = JSON.parse(rawArgs.trim() || "{}")
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: "invalid JSON",
            content: JSON.stringify(
              { ok: false, error: `Invalid JSON arguments: ${message}` },
              null,
              2
            )
          }
        }

        const validation = validateJsonAgainstSchema(parsed, options.schema)
        if (!validation.ok) {
          return {
            ok: false,
            preview: `${validation.errors.length} schema error${validation.errors.length === 1 ? "" : "s"}`,
            content: JSON.stringify(
              {
                ok: false,
                error: "Structured output failed JSON Schema validation.",
                validationErrors: validation.errors
              },
              null,
              2
            )
          }
        }

        lastValidated = parsed
        await options.onStructuredOutput?.(parsed)
        return {
          ok: true,
          preview: "structured output validated",
          content: JSON.stringify(
            {
              ok: true,
              structuredOutput: parsed
            },
            null,
            2
          )
        }
      })
  }
}
