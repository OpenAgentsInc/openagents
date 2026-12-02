import path from "node:path"
import {
  estimateTextTokens
} from "./systemPrompt.ts"

// ============================================================================
// 13. Per-Path FIFO FileOperationLockManager
// ============================================================================

interface QueuedLockWaiter {
  readonly kind: "file" | "exclusive"
  readonly pathKey: string
  readonly grant: () => void
}

export class FileOperationLockManager {
  private readonly lockedFiles = new Set<string>()
  private exclusiveActive = false
  private readonly waitQueue: Array<QueuedLockWaiter> = []
  private contentionCount = 0

  get activeFileCount(): number {
    return this.lockedFiles.size
  }

  get contentionWaits(): number {
    return this.contentionCount
  }

  private normalizePathKey(targetPath: string): string {
    return path.resolve(targetPath)
  }

  private hasExclusiveWaiterAhead(): boolean {
    return this.waitQueue.some((w) => w.kind === "exclusive")
  }

  private drainQueue(): void {
    while (this.waitQueue.length > 0) {
      const head = this.waitQueue[0]!
      if (head.kind === "exclusive") {
        if (this.exclusiveActive || this.lockedFiles.size > 0) break
        this.waitQueue.shift()
        this.exclusiveActive = true
        head.grant()
        break
      } else {
        if (this.exclusiveActive) break
        // Grant any non-conflicting file waiters up to the first exclusive barrier
        let grantedAny = false
        for (let i = 0; i < this.waitQueue.length; ) {
          const item = this.waitQueue[i]!
          if (item.kind === "exclusive") break
          if (!this.lockedFiles.has(item.pathKey)) {
            this.waitQueue.splice(i, 1)
            this.lockedFiles.add(item.pathKey)
            item.grant()
            grantedAny = true
          } else {
            i += 1
          }
        }
        if (!grantedAny) break
      }
    }
  }

  async acquireFileLock(targetPath: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new Error("File operation lock acquisition aborted.")
    }
    const key = this.normalizePathKey(targetPath)
    const mustWait =
      this.exclusiveActive || this.lockedFiles.has(key) || this.hasExclusiveWaiterAhead()
    if (!mustWait) {
      this.lockedFiles.add(key)
      let released = false
      return () => {
        if (released) return
        released = true
        this.lockedFiles.delete(key)
        this.drainQueue()
      }
    }

    this.contentionCount += 1
    await new Promise<void>((resolve, reject) => {
      let granted = false
      const waiter: QueuedLockWaiter = {
        kind: "file",
        pathKey: key,
        grant: () => {
          granted = true
          if (signal) signal.removeEventListener("abort", onAbort)
          resolve()
        }
      }
      const onAbort = () => {
        if (granted) return
        const idx = this.waitQueue.indexOf(waiter)
        if (idx >= 0) this.waitQueue.splice(idx, 1)
        reject(new Error(`File operation lock aborted while waiting for ${key}.`))
      }
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true })
      }
      this.waitQueue.push(waiter)
    })

    let released = false
    return () => {
      if (released) return
      released = true
      this.lockedFiles.delete(key)
      this.drainQueue()
    }
  }

  async withFileLock<T>(
    targetPath: string,
    fn: () => Promise<T> | T,
    signal?: AbortSignal
  ): Promise<T> {
    const release = await this.acquireFileLock(targetPath, signal)
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async acquireExclusiveLock(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      throw new Error("Exclusive lock acquisition aborted.")
    }
    if (!this.exclusiveActive && this.lockedFiles.size === 0 && this.waitQueue.length === 0) {
      this.exclusiveActive = true
      let released = false
      return () => {
        if (released) return
        released = true
        this.exclusiveActive = false
        this.drainQueue()
      }
    }

    this.contentionCount += 1
    await new Promise<void>((resolve, reject) => {
      let granted = false
      const waiter: QueuedLockWaiter = {
        kind: "exclusive",
        pathKey: "*",
        grant: () => {
          granted = true
          if (signal) signal.removeEventListener("abort", onAbort)
          resolve()
        }
      }
      const onAbort = () => {
        if (granted) return
        const idx = this.waitQueue.indexOf(waiter)
        if (idx >= 0) this.waitQueue.splice(idx, 1)
        reject(new Error("Exclusive file lock aborted while waiting."))
      }
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true })
      }
      this.waitQueue.push(waiter)
    })

    let released = false
    return () => {
      if (released) return
      released = true
      this.exclusiveActive = false
      this.drainQueue()
    }
  }
}

// ============================================================================
// 14. Usage-Ranked 2% Skill/Rule Catalog Budget & 8-Category Prompt Breakdown
// ============================================================================

export interface CatalogSkillDescriptor {
  readonly name: string
  readonly path: string
  readonly description: string
  readonly usageCount?: number | undefined
  readonly lastUsedAtMs?: number | undefined
  readonly pinned?: boolean | undefined
}

export interface CatalogRuleDescriptor {
  readonly name: string
  readonly path: string
  readonly description?: string | undefined
  readonly body: string
  readonly alwaysApply?: boolean | undefined
}

export interface BudgetedSkillAndRuleCatalog {
  readonly skillsSection: string
  readonly rulesSection: string
  readonly skillTokens: number
  readonly ruleTokens: number
  readonly includedSkills: number
  readonly omittedSkills: number
}

export const budgetSkillAndRuleCatalog = (opts: {
  readonly skills: ReadonlyArray<CatalogSkillDescriptor>
  readonly rules: ReadonlyArray<CatalogRuleDescriptor>
  readonly contextWindowTokens: number
  readonly skillContextFraction?: number | undefined
  readonly usagePinnedFraction?: number | undefined
}): BudgetedSkillAndRuleCatalog => {
  const ctxWindow = Math.max(2_048, opts.contextWindowTokens)
  const fraction = Math.max(0.005, Math.min(0.1, opts.skillContextFraction ?? 0.02))
  const pinnedFraction = Math.max(0, Math.min(1, opts.usagePinnedFraction ?? 0.5))
  const maxSkillTokens = Math.max(64, Math.floor(ctxWindow * fraction))
  const maxSkillChars = maxSkillTokens * 4
  const pinnedBudgetChars = Math.floor(maxSkillChars * pinnedFraction)

  const sortedSkills = [...opts.skills].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
    const ua = a.usageCount ?? 0
    const ub = b.usageCount ?? 0
    if (ua !== ub) return ub - ua
    const ta = a.lastUsedAtMs ?? 0
    const tb = b.lastUsedAtMs ?? 0
    if (ta !== tb) return tb - ta
    return a.name.localeCompare(b.name)
  })

  const header = "# Available Skills"
  const lines: Array<string> = []
  let usedChars = header.length + 1
  let includedSkills = 0
  let omittedSkills = 0

  for (const sk of sortedSkills) {
    const isActiveUsed = Boolean(sk.pinned) || (sk.usageCount ?? 0) > 0
    const remaining = maxSkillChars - usedChars
    if (remaining < 32) {
      omittedSkills += 1
      continue
    }
    const cleanDesc = sk.description.replace(/\s+/g, " ").trim()
    let line: string
    if (isActiveUsed && usedChars < pinnedBudgetChars && remaining >= 140) {
      const cap = Math.min(480, remaining - sk.name.length - sk.path.length - 10)
      const descSlice =
        cleanDesc.length <= cap ? cleanDesc : `${cleanDesc.slice(0, Math.max(24, cap - 3)).trimEnd()}...`
      line = `- ${sk.name} (${sk.path}): ${descSlice}`
    } else if (remaining >= 140 && cleanDesc.length > 0) {
      const availDesc = Math.min(180, remaining - sk.name.length - sk.path.length - 16)
      if (availDesc < 80) {
        line = `- ${sk.name} (${sk.path})`
      } else {
        const descSlice =
          cleanDesc.length <= availDesc
            ? cleanDesc
            : `${cleanDesc.slice(0, Math.max(24, availDesc - 3)).trimEnd()}...`
        line = `- ${sk.name} (${sk.path}): ${descSlice}`
      }
    } else {
      line = `- ${sk.name} (${sk.path})`
    }

    if (usedChars + line.length + 1 > maxSkillChars) {
      const pathOnly = `- ${sk.name} (${sk.path})`
      if (usedChars + pathOnly.length + 1 <= maxSkillChars) {
        lines.push(pathOnly)
        usedChars += pathOnly.length + 1
        includedSkills += 1
      } else {
        omittedSkills += 1
      }
      continue
    }
    lines.push(line)
    usedChars += line.length + 1
    includedSkills += 1
  }

  if (omittedSkills > 0) {
    const omitLine = `(${omittedSkills} additional skills omitted for context budget)`
    if (usedChars + omitLine.length + 1 <= maxSkillChars) {
      lines.push(omitLine)
      usedChars += omitLine.length + 1
    }
  }

  const skillsSection = lines.length > 0 ? `${header}\n${lines.join("\n")}` : ""
  const skillTokens = Math.min(maxSkillTokens, estimateTextTokens(skillsSection.length))

  // Rules: `alwaysApply` rules inline their body; conditional rules emit compact lazy pointers!
  const ruleBlocks: Array<string> = []
  const lazyPointers: Array<string> = []
  for (const r of opts.rules) {
    if (r.alwaysApply) {
      ruleBlocks.push(`## Rule: ${r.name} (${r.path})\n${r.body.trim()}`)
    } else {
      const desc = (r.description ?? "").replace(/\s+/g, " ").trim()
      lazyPointers.push(desc ? `- ${r.path}: ${desc}` : `- ${r.path}`)
    }
  }
  if (lazyPointers.length > 0) {
    ruleBlocks.push(
      `## Conditional Rules (read file when condition applies)\n${lazyPointers.join("\n")}`
    )
  }
  const rulesSection = ruleBlocks.join("\n\n")
  const ruleTokens = estimateTextTokens(rulesSection.length)

  return {
    skillsSection,
    rulesSection,
    skillTokens,
    ruleTokens,
    includedSkills,
    omittedSkills
  }
}

export type PromptTokenBreakdownCategory =
  | "system_prompt"
  | "tools"
  | "rules"
  | "skills"
  | "mcp"
  | "subagents"
  | "summarized_conversation"
  | "conversation"

export interface PromptTokenBreakdownSnapshot {
  readonly categories: Record<PromptTokenBreakdownCategory, number>
  readonly totalTokens: number
}

export const computePromptTokenBreakdown = (input: {
  readonly systemPromptText: string
  readonly toolsJsonText: string
  readonly rulesText?: string | undefined
  readonly skillsText?: string | undefined
  readonly mcpCatalogText?: string | undefined
  readonly subagentsText?: string | undefined
  readonly summarizedConversationText?: string | undefined
  readonly conversationText: string
}): PromptTokenBreakdownSnapshot => {
  const mcpText = input.mcpCatalogText ?? ""
  const rulesText = input.rulesText ?? ""
  const skillsText = input.skillsText ?? ""
  const subagentsText = input.subagentsText ?? ""
  const summaryText = input.summarizedConversationText ?? ""

  const mcpTok = estimateTextTokens(mcpText.length)
  const rulesTok = estimateTextTokens(rulesText.length)
  const skillsTok = estimateTextTokens(skillsText.length)
  const subagentsTok = estimateTextTokens(subagentsText.length)
  // Subtract embedded dynamic-catalog chars if `mcpCatalogText` was included inside `systemPromptText`
  const embeddedMcpLen =
    mcpText.length > 0 && input.systemPromptText.includes(mcpText) ? mcpText.length : 0
  const pureSysChars = Math.max(0, input.systemPromptText.length - embeddedMcpLen)
  const sysTok = estimateTextTokens(pureSysChars)
  const toolsTok = estimateTextTokens(input.toolsJsonText.length)
  const summaryTok = estimateTextTokens(summaryText.length)
  const convTok = estimateTextTokens(input.conversationText.length)

  const categories: Record<PromptTokenBreakdownCategory, number> = {
    system_prompt: sysTok,
    tools: toolsTok,
    rules: rulesTok,
    skills: skillsTok,
    mcp: mcpTok,
    subagents: subagentsTok,
    summarized_conversation: summaryTok,
    conversation: convTok
  }
  const totalTokens = Object.values(categories).reduce((a, b) => a + b, 0)
  return { categories, totalTokens }
}

