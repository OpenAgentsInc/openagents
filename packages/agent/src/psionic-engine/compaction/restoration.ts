import fs from "node:fs"
import path from "node:path"
import {
  extractDeniedOrErroredReadPaths,
  isDeniedOrErroredReadResult,
  normalizeTrackedPathForExclusion
} from "./boundaries.ts"
import { truncateHeadTail } from "./sharedHelpers.ts"
import { estimateHistoryTokens, type CompactionMessageLike } from "./types.ts"
export const DEFAULT_POST_COMPACTION_MAX_FILES = 5
export const DEFAULT_POST_COMPACTION_MAX_CHARS = 50_000
export const DEFAULT_POST_COMPACTION_MAX_TOKENS = 50_000
export const DEFAULT_POST_COMPACTION_PER_FILE_MAX_CHARS = 12_000
const POST_COMPACTION_MCP_MAX_CHARS = 8_000
const POST_COMPACTION_SKILLS_MAX_CHARS = 16_000
const POST_COMPACTION_REACTIVE_RETRY_MCP_MAX_CHARS = 1_500
const POST_COMPACTION_REACTIVE_RETRY_SKILLS_MAX_CHARS = 4_000
export type PostCompactionMode = "manual" | "auto" | "reactive"
export interface PostCompactionFileEntry {
  readonly path: string
  readonly content: string
  readonly readAtMs?: number | undefined
  readonly lastOp?: "read" | "write" | "edit" | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
  readonly isPartialView?: boolean | undefined
  readonly denied?: boolean | undefined
  readonly errored?: boolean | undefined
}
export interface PostCompactionTodoItem {
  readonly id: string
  readonly content: string
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
  readonly priority?: "high" | "medium" | "low" | undefined
}
export interface PostCompactionInvokedSkill {
  readonly name: string
  readonly skillPath: string
  readonly source: string
  readonly content: string
  readonly matchedPath?: string | undefined
}
export interface PostCompactionMcpInstruction {
  readonly serverName: string
  readonly instructions: string
}
export const MAX_RESTORED_SUBAGENTS = 20
export const MAX_RESTORED_IDLE_SUBAGENTS = 10
export const MAX_RESTORED_BACKGROUND_TASKS = 16
export interface PostCompactionSubagentEntry {
  readonly id: string
  readonly subagentType?: string | undefined
  readonly description?: string | undefined
  readonly status: "running" | "idle" | "completed" | "failed" | "error" | "stopped"
  readonly taskId?: string | undefined
  readonly model?: string | undefined
  readonly startTime?: number | undefined
}
export interface PostCompactionBackgroundTaskEntry {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly status: "running"
  readonly command?: string | undefined
  readonly outputFile?: string | undefined
  readonly subagentId?: string | undefined
}
export interface PostCompactionRestorationInput<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly mode: PostCompactionMode
  readonly overflowAttempt?: number | undefined
  readonly existingMessages?: ReadonlyArray<TMessage> | undefined
  readonly recentFiles?: ReadonlyArray<PostCompactionFileEntry> | undefined
  readonly todos?: ReadonlyArray<PostCompactionTodoItem> | undefined
  readonly subagents?: ReadonlyArray<PostCompactionSubagentEntry> | undefined
  readonly backgroundTasks?: ReadonlyArray<PostCompactionBackgroundTaskEntry> | undefined
  readonly invokedSkills?: ReadonlyArray<PostCompactionInvokedSkill> | undefined
  readonly contextNotesBlock?: string | undefined
  readonly invokedSkillsBlock?: string | undefined
  readonly historyMessages?: ReadonlyArray<CompactionMessageLike> | undefined
  readonly excludedPaths?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly mcpInstructions?: ReadonlyArray<PostCompactionMcpInstruction> | undefined
  readonly maxFiles?: number | undefined
  readonly maxTotalChars?: number | undefined
  readonly maxTotalTokens?: number | undefined
  readonly maxPerFileChars?: number | undefined
}
export interface PostCompactionRestorationOutput<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly messages: ReadonlyArray<TMessage>
  readonly restoredFiles: ReadonlyArray<string>
  readonly restoredTodoCount: number
  readonly restoredSubagentCount: number
  readonly restoredTaskCount: number
  readonly restoredSkillCount: number
  readonly restoredMcpServerCount: number
  readonly skippedHeavyFiles: boolean
  readonly totalChars: number
  readonly estimatedTokens: number
}
function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}
function formatRestoredTodosXml(todos: ReadonlyArray<PostCompactionTodoItem>): {
  readonly xml: string
  readonly count: number
} {
  const activeCount = todos.filter(
    (i) => i.status === "pending" || i.status === "in_progress"
  ).length
  if (activeCount === 0) return { xml: "", count: 0 }
  const completedCount = todos.filter((i) => i.status === "completed").length
  const lines: Array<string> = [
    `<restored_todos active="${activeCount}" completed="${completedCount}" total="${todos.length}">`
  ]
  for (const item of todos) {
    const icon =
      item.status === "completed"
        ? "✓"
        : item.status === "in_progress"
          ? "◐"
          : item.status === "cancelled"
            ? "✕"
            : "○"
    const prio = item.priority ? ` [${item.priority}]` : ""
    lines.push(`- ${icon} (${item.status}) ${item.content}${prio} [id:${item.id}]`)
  }
  lines.push("</restored_todos>")
  return { xml: lines.join("\n"), count: todos.length }
}
export function selectSubagentsForRestoration(
  entries: ReadonlyArray<PostCompactionSubagentEntry>,
  runningSubagentIds?: ReadonlySet<string>
): ReadonlyArray<PostCompactionSubagentEntry> {
  if (entries.length === 0) return []
  const seen = new Set<string>()
  const active: Array<PostCompactionSubagentEntry> = []
  const idle: Array<PostCompactionSubagentEntry> = []
  for (const item of entries) {
    const id = item.id.trim()
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)
    if (item.status === "running" || (runningSubagentIds?.has(id) ?? false)) {
      active.push({ ...item, id, status: "running" })
    } else {
      idle.push({ ...item, id })
    }
  }
  idle.sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0))
  return [...active, ...idle.slice(0, MAX_RESTORED_IDLE_SUBAGENTS)].slice(0, MAX_RESTORED_SUBAGENTS)
}
function formatRestoredSubagentsXml(
  entries: ReadonlyArray<PostCompactionSubagentEntry>,
  runningSubagentIds?: ReadonlySet<string>
): { readonly xml: string; readonly count: number } {
  const selected = selectSubagentsForRestoration(entries, runningSubagentIds)
  if (selected.length === 0) return { xml: "", count: 0 }
  const activeCount = selected.filter((s) => s.status === "running").length
  const lines: Array<string> = [
    `<restored_subagents active="${activeCount}" idle="${selected.length - activeCount}" total="${selected.length}">`,
    "Existing subagents survive compaction — resume or inspect them by id instead of spawning duplicates:"
  ]
  for (const sub of selected) {
    const typeTag = sub.subagentType ? ` [${sub.subagentType}]` : ""
    const desc = (sub.description ?? "").replace(/\s+/g, " ").trim().slice(0, 120)
    const taskTag = sub.taskId ? ` task_id=${sub.taskId}` : ""
    lines.push(
      `- (${sub.status}) id=${sub.id}${typeTag}${taskTag}${desc.length > 0 ? ` — ${desc}` : ""}`
    )
  }
  lines.push("</restored_subagents>")
  return { xml: lines.join("\n"), count: selected.length }
}
function formatRestoredBackgroundTasksXml(
  tasks: ReadonlyArray<PostCompactionBackgroundTaskEntry>
): { readonly xml: string; readonly count: number } {
  const running = tasks
    .filter((t) => t.status === "running" && t.id.trim().length > 0)
    .slice(0, MAX_RESTORED_BACKGROUND_TASKS)
  if (running.length === 0) return { xml: "", count: 0 }
  const lines: Array<string> = [
    `<restored_background_tasks running="${running.length}">`,
    "Running background tasks survive compaction — check progress with task_output or stop with task_stop:"
  ]
  for (const task of running) {
    const cmdOrLabel = (task.command ?? task.label).replace(/\s+/g, " ").trim().slice(0, 120)
    const outAttr = task.outputFile ? ` output_file=${task.outputFile}` : ""
    const subAttr = task.subagentId ? ` subagent_id=${task.subagentId}` : ""
    lines.push(`- (${task.kind}) id=${task.id}${subAttr}${outAttr} — ${cmdOrLabel}`)
  }
  lines.push("</restored_background_tasks>")
  return { xml: lines.join("\n"), count: running.length }
}
function formatRestoredMcpInstructionsXml(
  entries: ReadonlyArray<PostCompactionMcpInstruction> | undefined,
  maxChars: number
): { readonly xml: string; readonly serverCount: number } {
  if (!entries || entries.length === 0 || maxChars <= 0) return { xml: "", serverCount: 0 }
  const seen = new Set<string>()
  const deduped: Array<PostCompactionMcpInstruction> = []
  for (const item of entries) {
    const name = item.serverName.trim()
    const body = item.instructions.trim()
    if (name.length === 0 || body.length === 0 || seen.has(name)) continue
    seen.add(name)
    deduped.push({ serverName: name, instructions: body })
  }
  if (deduped.length === 0) return { xml: "", serverCount: 0 }
  const blocks: Array<string> = []
  let usedChars = "<restored_mcp_instructions>\n\n</restored_mcp_instructions>".length
  const perServerCap = Math.max(400, Math.floor(maxChars / Math.max(1, deduped.length)))
  for (const item of deduped) {
    const remaining = maxChars - usedChars
    if (remaining < 120) break
    const bodyCap = Math.min(perServerCap, Math.max(80, remaining - 80))
    const body =
      item.instructions.length > bodyCap
        ? truncateHeadTail(item.instructions, bodyCap)
        : item.instructions
    const block = `<mcp_server name="${escapeXmlAttr(item.serverName)}">\n${body}\n</mcp_server>`
    if (blocks.length > 0 && usedChars + block.length + 1 > maxChars) break
    blocks.push(block)
    usedChars += block.length + 1
  }
  if (blocks.length === 0) return { xml: "", serverCount: 0 }
  return {
    xml: `<restored_mcp_instructions>\n${blocks.join("\n")}\n</restored_mcp_instructions>`,
    serverCount: blocks.length
  }
}
function formatRestoredInvokedSkillsBlock<TMessage extends CompactionMessageLike>(
  input: PostCompactionRestorationInput<TMessage>,
  maxChars: number
): { readonly block: string; readonly count: number } {
  if (maxChars <= 0) return { block: "", count: 0 }
  const existingInvokedSkillContents = (input.existingMessages ?? [])
    .filter((m) => m.content.includes("<invoked_skills>"))
    .map((m) => m.content)
    .join("\n")
  const skills = input.invokedSkills ?? []
  const alreadyPresent =
    existingInvokedSkillContents.length > 0 &&
    (skills.length > 0
      ? skills.every((s) =>
          existingInvokedSkillContents.includes(`name="${escapeXmlAttr(s.name)}"`)
        )
      : input.invokedSkillsBlock !== undefined
        ? existingInvokedSkillContents.includes(input.invokedSkillsBlock.trim())
        : true)
  if (alreadyPresent) return { block: "", count: 0 }
  if (input.invokedSkillsBlock && input.invokedSkillsBlock.trim().length > 0) {
    const raw = input.invokedSkillsBlock.trim()
    const wrapped = raw.includes("<invoked_skills>")
      ? raw
      : `<invoked_skills>\n${raw}\n</invoked_skills>`
    const clipped =
      wrapped.length > maxChars
        ? `<invoked_skills>\n${truncateHeadTail(
            wrapped.replace(/^<invoked_skills>\s*/i, "").replace(/\s*<\/invoked_skills>$/i, ""),
            Math.max(120, maxChars - 40)
          )}\n</invoked_skills>`
        : wrapped
    return {
      block: clipped,
      count: Math.max(1, clipped.match(/<skill\b/g)?.length ?? input.invokedSkills?.length ?? 1)
    }
  }
  if (skills.length === 0) return { block: "", count: 0 }
  const seen = new Set<string>()
  const uniqueSkills: Array<PostCompactionInvokedSkill> = []
  for (const s of skills) {
    const key = `${s.name}:${s.skillPath}`
    if (seen.has(key) || s.content.trim().length === 0) continue
    seen.add(key)
    uniqueSkills.push(s)
  }
  if (uniqueSkills.length === 0) return { block: "", count: 0 }
  const perSkillBudget = Math.max(400, Math.floor(maxChars / Math.max(1, uniqueSkills.length)))
  const blocks: Array<string> = []
  let total = "<invoked_skills>\n\n</invoked_skills>".length
  for (const item of uniqueSkills) {
    const remaining = maxChars - total
    if (remaining < 120) break
    const bodyCap = Math.min(perSkillBudget, Math.max(80, remaining - 100))
    const clipped =
      item.content.length > bodyCap
        ? `${item.content.slice(0, bodyCap)}\n…[trimmed for compaction survival]`
        : item.content
    const matchedAttr = item.matchedPath ? ` matched_path="${escapeXmlAttr(item.matchedPath)}"` : ""
    const block = `<skill name="${escapeXmlAttr(item.name)}" path="${escapeXmlAttr(item.skillPath)}" source="${escapeXmlAttr(item.source)}"${matchedAttr}>\n${clipped}\n</skill>`
    if (blocks.length > 0 && total + block.length + 1 > maxChars) break
    blocks.push(block)
    total += block.length + 1
  }
  if (blocks.length === 0) return { block: "", count: 0 }
  return {
    block: `<invoked_skills>\n${blocks.join("\n")}\n</invoked_skills>`,
    count: blocks.length
  }
}
export function buildPostCompactionRestoration<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(input: PostCompactionRestorationInput<TMessage>): PostCompactionRestorationOutput<TMessage> {
  const attempt = Math.max(1, Math.floor(input.overflowAttempt ?? 1))
  const isEmergencyReactive = input.mode === "reactive" && attempt >= 2
  const isExtremeReactive = input.mode === "reactive" && attempt >= 3
  const maxFiles = Math.max(0, Math.floor(input.maxFiles ?? DEFAULT_POST_COMPACTION_MAX_FILES))
  const requestedMaxChars =
    input.maxTotalChars !== undefined && Number.isFinite(input.maxTotalChars)
      ? Math.max(0, Math.floor(input.maxTotalChars))
      : DEFAULT_POST_COMPACTION_MAX_CHARS
  const requestedMaxTokens =
    input.maxTotalTokens !== undefined && Number.isFinite(input.maxTotalTokens)
      ? Math.max(0, Math.floor(input.maxTotalTokens))
      : DEFAULT_POST_COMPACTION_MAX_TOKENS
  const effectiveMaxChars = Math.min(requestedMaxChars, requestedMaxTokens * 4)
  const perFileCap = Math.min(
    effectiveMaxChars,
    Math.max(256, Math.floor(input.maxPerFileChars ?? DEFAULT_POST_COMPACTION_PER_FILE_MAX_CHARS))
  )
  let remainingChars = effectiveMaxChars
  const sections: Array<string> = []
  const restoredFiles: Array<string> = []
  let restoredTodoCount = 0
  let restoredSubagentCount = 0
  let restoredTaskCount = 0
  let restoredMcpServerCount = 0
  const rawCandidateNotes = input.contextNotesBlock?.trim() ?? ""
  const exactNotesAlreadyPresent =
    rawCandidateNotes.length > 0 &&
    (input.existingMessages?.some((m) => m.content.includes(rawCandidateNotes)) ?? false)
  if (!exactNotesAlreadyPresent && rawCandidateNotes.length > 0 && remainingChars >= 80) {
    const notesBudget = isExtremeReactive
      ? Math.min(remainingChars, 1_600)
      : isEmergencyReactive
        ? Math.min(remainingChars, 4_000)
        : Math.min(remainingChars, 16_384)
    const boundedNotes =
      rawCandidateNotes.length > notesBudget
        ? truncateHeadTail(rawCandidateNotes, notesBudget)
        : rawCandidateNotes
    sections.push(boundedNotes)
    remainingChars = Math.max(0, remainingChars - boundedNotes.length - 2)
  }
  if (input.todos && input.todos.length > 0 && remainingChars >= 120) {
    const todoFormatted = formatRestoredTodosXml(input.todos)
    if (todoFormatted.xml.length > 0) {
      const bounded =
        todoFormatted.xml.length > remainingChars
          ? truncateHeadTail(todoFormatted.xml, remainingChars)
          : todoFormatted.xml
      sections.push(bounded)
      remainingChars = Math.max(0, remainingChars - bounded.length - 2)
      restoredTodoCount = todoFormatted.count
    }
  }
  const runningSubagentIdsFromTasks = new Set<string>(
    (input.backgroundTasks ?? [])
      .filter((t) => t.status === "running" && t.subagentId)
      .map((t) => t.subagentId!)
  )
  if (input.subagents && input.subagents.length > 0 && remainingChars >= 140) {
    const subFormatted = formatRestoredSubagentsXml(input.subagents, runningSubagentIdsFromTasks)
    if (subFormatted.xml.length > 0) {
      const bounded =
        subFormatted.xml.length > remainingChars
          ? truncateHeadTail(subFormatted.xml, remainingChars)
          : subFormatted.xml
      sections.push(bounded)
      remainingChars = Math.max(0, remainingChars - bounded.length - 2)
      restoredSubagentCount = subFormatted.count
    }
  }
  if (input.backgroundTasks && input.backgroundTasks.length > 0 && remainingChars >= 140) {
    const taskFormatted = formatRestoredBackgroundTasksXml(input.backgroundTasks)
    if (taskFormatted.xml.length > 0) {
      const bounded =
        taskFormatted.xml.length > remainingChars
          ? truncateHeadTail(taskFormatted.xml, remainingChars)
          : taskFormatted.xml
      sections.push(bounded)
      remainingChars = Math.max(0, remainingChars - bounded.length - 2)
      restoredTaskCount = taskFormatted.count
    }
  }
  if (
    !isExtremeReactive &&
    input.mcpInstructions &&
    input.mcpInstructions.length > 0 &&
    remainingChars >= 160
  ) {
    const mcpBudget = Math.min(
      remainingChars,
      isEmergencyReactive
        ? POST_COMPACTION_REACTIVE_RETRY_MCP_MAX_CHARS
        : POST_COMPACTION_MCP_MAX_CHARS
    )
    const mcpFormatted = formatRestoredMcpInstructionsXml(input.mcpInstructions, mcpBudget)
    if (mcpFormatted.xml.length > 0) {
      sections.push(mcpFormatted.xml)
      remainingChars = Math.max(0, remainingChars - mcpFormatted.xml.length - 2)
      restoredMcpServerCount = mcpFormatted.serverCount
    }
  }
  const skillsBudget = isExtremeReactive
    ? 0
    : Math.min(
        remainingChars,
        isEmergencyReactive
          ? POST_COMPACTION_REACTIVE_RETRY_SKILLS_MAX_CHARS
          : POST_COMPACTION_SKILLS_MAX_CHARS
      )
  const skillsFormatted = formatRestoredInvokedSkillsBlock(input, skillsBudget)
  if (skillsFormatted.block.length > 0) {
    remainingChars = Math.max(0, remainingChars - skillsFormatted.block.length - 2)
  }
  const skippedHeavyFiles = isEmergencyReactive && (input.recentFiles?.length ?? 0) > 0
  if (
    !isEmergencyReactive &&
    maxFiles > 0 &&
    input.recentFiles &&
    input.recentFiles.length > 0 &&
    remainingChars >= 200
  ) {
    const deniedOrExcludedSet = new Set<string>(
      extractDeniedOrErroredReadPaths(input.existingMessages ?? [], input.cwd)
    )
    if (input.historyMessages && input.historyMessages.length > 0) {
      for (const p of extractDeniedOrErroredReadPaths(input.historyMessages, input.cwd)) {
        deniedOrExcludedSet.add(p)
      }
    }
    if (input.excludedPaths) {
      for (const raw of input.excludedPaths) {
        const abs = normalizeTrackedPathForExclusion(raw, input.cwd)
        const rel = normalizeTrackedPathForExclusion(raw)
        if (abs) deniedOrExcludedSet.add(abs)
        if (rel) deniedOrExcludedSet.add(rel)
      }
    }
    const byPath = new Map<string, PostCompactionFileEntry>()
    for (const entry of input.recentFiles) {
      const normalized = entry.path.trim()
      if (normalized.length === 0 || entry.content.length === 0) continue
      if (entry.denied === true || entry.errored === true) continue
      if (
        (entry.lastOp === undefined || entry.lastOp === "read") &&
        isDeniedOrErroredReadResult(entry.content)
      ) {
        continue
      }
      const normAbs = normalizeTrackedPathForExclusion(normalized, input.cwd)
      const normRel = normalizeTrackedPathForExclusion(normalized)
      if (
        (entry.lastOp === undefined || entry.lastOp === "read") &&
        (deniedOrExcludedSet.has(normalized) ||
          (normAbs.length > 0 && deniedOrExcludedSet.has(normAbs)) ||
          (normRel.length > 0 && deniedOrExcludedSet.has(normRel)))
      ) {
        continue
      }
      const existing = byPath.get(normalized)
      if (!existing || (entry.readAtMs ?? 0) >= (existing.readAtMs ?? 0)) {
        byPath.set(normalized, { ...entry, path: normalized })
      }
    }
    const sorted = [...byPath.values()]
      .sort((a, b) => (b.readAtMs ?? 0) - (a.readAtMs ?? 0))
      .slice(0, maxFiles)
    const fileBlocks: Array<string> = []
    let filesBudget = Math.max(0, remainingChars - "<restored_files>\n\n</restored_files>".length)
    for (const file of sorted) {
      if (filesBudget < 160) break
      const attrs: Array<string> = [`path="${escapeXmlAttr(file.path)}"`]
      if (file.lastOp) attrs.push(`op="${file.lastOp}"`)
      if (file.offset !== undefined) attrs.push(`offset="${file.offset}"`)
      if (file.limit !== undefined) attrs.push(`limit="${file.limit}"`)
      const openTag = `<restored_file ${attrs.join(" ")}>`
      const closeTag = "</restored_file>"
      const bodyLimit = Math.min(perFileCap, filesBudget - openTag.length - closeTag.length - 3)
      if (bodyLimit < 80) break
      const body =
        file.content.length > bodyLimit ? truncateHeadTail(file.content, bodyLimit) : file.content
      const block = `${openTag}\n${body}\n${closeTag}`
      fileBlocks.push(block)
      restoredFiles.push(file.path)
      filesBudget = Math.max(0, filesBudget - block.length - 1)
    }
    if (fileBlocks.length > 0) {
      sections.push(
        `<restored_files count="${fileBlocks.length}">\n${fileBlocks.join("\n")}\n</restored_files>`
      )
    }
  }
  const messages: Array<TMessage> = []
  if (sections.length > 0) {
    messages.push({
      role: "user",
      content: `<post_compaction_restoration mode="${input.mode}">\nWorking state restored after context compaction:\n${sections.join("\n\n")}\n</post_compaction_restoration>`
    } as TMessage)
  }
  if (skillsFormatted.block.length > 0) {
    messages.push({ role: "user", content: skillsFormatted.block } as TMessage)
  }
  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0)
  return {
    messages,
    restoredFiles,
    restoredTodoCount,
    restoredSubagentCount,
    restoredTaskCount,
    restoredSkillCount: skillsFormatted.count,
    restoredMcpServerCount,
    skippedHeavyFiles,
    totalChars,
    estimatedTokens: estimateHistoryTokens(messages)
  }
}
export function buildPostCompactionRestorationMessages<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(input: PostCompactionRestorationInput<TMessage>): ReadonlyArray<TMessage> {
  return buildPostCompactionRestoration(input).messages
}
export interface FileStateEntrySnapshotLike {
  readonly path: string
  readonly readAtMs: number
  readonly lastOp?: "read" | "write" | "edit" | undefined
  readonly offset?: number | undefined
  readonly limit?: number | undefined
  readonly isPartialView?: boolean | undefined
}
export interface FileStateCacheValuesLike {
  values(): ReadonlyArray<FileStateEntrySnapshotLike>
}
export function collectRecentFilesForRestoration(
  cache: FileStateCacheValuesLike,
  options: {
    readonly cwd?: string | undefined
    readonly maxFiles?: number | undefined
    readonly maxPerFileBytes?: number | undefined
    readonly readFileBuffer?: ((filePath: string) => Buffer) | undefined
    readonly history?: ReadonlyArray<CompactionMessageLike> | undefined
    readonly excludedPaths?: Iterable<string> | undefined
    readonly evictedReadPaths?: Iterable<string> | undefined
  } = {}
): ReadonlyArray<PostCompactionFileEntry> {
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? DEFAULT_POST_COMPACTION_MAX_FILES))
  if (maxFiles === 0) return []
  const maxBytes = Math.max(1_024, Math.floor(options.maxPerFileBytes ?? 256 * 1024))
  const readBuf = options.readFileBuffer ?? ((p: string) => fs.readFileSync(p))
  const cwd = options.cwd
    ? (() => {
        try {
          return fs.realpathSync(options.cwd)
        } catch {
          return options.cwd
        }
      })()
    : undefined
  const excludedReadSet = new Set<string>()
  if (options.history && options.history.length > 0) {
    for (const p of extractDeniedOrErroredReadPaths(options.history, cwd)) excludedReadSet.add(p)
  }
  const addExcluded = (items: Iterable<string> | undefined): void => {
    if (!items) return
    for (const raw of items) {
      const abs = normalizeTrackedPathForExclusion(raw, cwd)
      const rel = normalizeTrackedPathForExclusion(raw)
      if (abs) excludedReadSet.add(abs)
      if (rel) excludedReadSet.add(rel)
    }
  }
  addExcluded(options.excludedPaths)
  addExcluded(options.evictedReadPaths)
  const entries = [...cache.values()].sort((a, b) => b.readAtMs - a.readAtMs)
  const out: Array<PostCompactionFileEntry> = []
  for (const entry of entries) {
    if (out.length >= maxFiles) break
    if (entry.lastOp === undefined || entry.lastOp === "read") {
      const entryAbs = normalizeTrackedPathForExclusion(entry.path, cwd)
      const entryRel =
        cwd && path.isAbsolute(entry.path)
          ? normalizeTrackedPathForExclusion(path.relative(cwd, entry.path))
          : normalizeTrackedPathForExclusion(entry.path)
      if (
        excludedReadSet.has(entry.path) ||
        (entryAbs.length > 0 && excludedReadSet.has(entryAbs)) ||
        (entryRel.length > 0 && excludedReadSet.has(entryRel))
      ) {
        continue
      }
    }
    let buf: Buffer
    try {
      buf = readBuf(entry.path)
    } catch {
      continue
    }
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) continue
    if (buf.subarray(0, Math.min(buf.byteLength, 8_192)).includes(0)) continue
    const rawText = buf.toString("utf8")
    const text = (() => {
      if (entry.offset === undefined && entry.limit === undefined) return rawText
      const allLines = rawText.split("\n")
      const startIdx =
        entry.offset !== undefined && Number.isFinite(entry.offset) && entry.offset > 0
          ? Math.max(0, Math.floor(entry.offset) - 1)
          : 0
      const endIdx =
        entry.limit !== undefined && Number.isFinite(entry.limit) && entry.limit > 0
          ? startIdx + Math.floor(entry.limit)
          : allLines.length
      if (startIdx >= allLines.length) return rawText
      const sliced = allLines.slice(startIdx, endIdx).join("\n")
      return sliced.length > 0 ? sliced : rawText
    })()
    const displayPath =
      cwd && path.isAbsolute(entry.path)
        ? (() => {
            const rel = path.relative(cwd, entry.path)
            return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
              ? rel
              : entry.path
          })()
        : entry.path
    out.push({
      path: displayPath,
      content: text,
      readAtMs: entry.readAtMs,
      lastOp: entry.lastOp,
      offset: entry.offset,
      limit: entry.limit,
      isPartialView: entry.isPartialView
    })
  }
  return out
}
