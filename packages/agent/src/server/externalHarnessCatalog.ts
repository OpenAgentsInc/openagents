/**
 * Local Computer Multi-Harness Session Catalog (`Wave D3`).
 *
 * Indexes & tails local coding transcripts across Psionic Code, Claude Code, Codex,
 * Cursor, Gemini CLI, Antigravity, OpenCode, and Hermes directly inside `PsionicDaemonServer`
 * using `@openagentsinc/shared/atif-conversation-import.ts` (with automatic secret scrubbing),
 * so paired Mode-1 mobile apps view and continue ANY harness's chats with zero cloud calls.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  convertConversationImport,
  type ImportedTurnEventInput
} from "@openagentsinc/shared/atif-conversation-import.ts"

export type ExternalHarnessName =
  | "psionic-code"
  | "claude-code"
  | "codex"
  | "cursor"
  | "gemini-cli"
  | "antigravity"
  | "opencode"
  | "hermes"

export interface ExternalCatalogRoot {
  readonly harness: ExternalHarnessName
  readonly dir: string
  readonly maxDepth?: number | undefined
}

export interface ExternalCatalogSessionSummary {
  readonly catalogId: string
  readonly harness: ExternalHarnessName
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly turnCount: number
  readonly messageCount: number
  readonly stepCount: number
  readonly controlMode: "observed" | "handoff_ready"
}

export interface ExternalCatalogSessionDetail extends ExternalCatalogSessionSummary {
  readonly events: ReadonlyArray<ImportedTurnEventInput>
}

interface CachedCatalogEntry {
  readonly filePath: string
  readonly mtimeMs: number
  readonly size: number
  readonly detail: ExternalCatalogSessionDetail
}

const MAX_SCANNED_FILES_PER_ROOT = 40
const MAX_TRANSCRIPT_FILE_BYTES = 8 * 1024 * 1024 // 8 MiB fast bound for live mobile browsing

export function defaultExternalCatalogRoots(
  homeDir: string = os.homedir(),
  explicitRoots?: ReadonlyArray<ExternalCatalogRoot>
): ReadonlyArray<ExternalCatalogRoot> {
  if (explicitRoots && explicitRoots.length > 0) {
    return explicitRoots
  }
  const claudeAppSupport =
    process.platform === "darwin"
      ? path.join(homeDir, "Library", "Application Support", "Claude")
      : process.platform === "win32"
        ? path.join(process.env["APPDATA"] ?? path.join(homeDir, "AppData", "Roaming"), "Claude")
        : path.join(homeDir, ".config", "Claude")

  return [
    { harness: "psionic-code", dir: path.join(homeDir, ".openagents", "psionic-code", "sessions"), maxDepth: 3 },
    { harness: "claude-code", dir: path.join(homeDir, ".claude", "projects"), maxDepth: 4 },
    { harness: "claude-code", dir: path.join(claudeAppSupport, "claude-code-sessions"), maxDepth: 4 },
    { harness: "codex", dir: path.join(homeDir, ".codex", "sessions"), maxDepth: 5 },
    { harness: "cursor", dir: path.join(homeDir, ".cursor", "projects"), maxDepth: 5 },
    { harness: "gemini-cli", dir: path.join(homeDir, ".gemini", "tmp"), maxDepth: 4 },
    { harness: "antigravity", dir: path.join(homeDir, ".gemini", "antigravity", "brain"), maxDepth: 4 },
    { harness: "opencode", dir: path.join(homeDir, ".local", "share", "opencode"), maxDepth: 4 },
    { harness: "hermes", dir: path.join(homeDir, ".hermes", "sessions"), maxDepth: 3 }
  ]
}

function isCandidateTranscriptFile(name: string, harness: ExternalHarnessName): boolean {
  const lower = name.toLowerCase()
  if (lower.includes("full.jsonl") || lower.endsWith(".lock") || lower.startsWith(".")) {
    return false
  }
  if (harness === "antigravity") {
    return lower === "transcript.jsonl"
  }
  return lower.endsWith(".jsonl") || lower.endsWith(".atif.json") || lower.endsWith(".json")
}

function collectRecentFiles(
  rootDir: string,
  harness: ExternalHarnessName,
  maxDepth: number
): ReadonlyArray<{ readonly filePath: string; readonly mtimeMs: number; readonly size: number }> {
  if (!fs.existsSync(rootDir)) return []
  const collected: Array<{ readonly filePath: string; readonly mtimeMs: number; readonly size: number }> = []

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || collected.length >= MAX_SCANNED_FILES_PER_ROOT * 3) return
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "blobs") continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full, depth + 1)
      } else if (ent.isFile() && isCandidateTranscriptFile(ent.name, harness)) {
        try {
          const st = fs.statSync(full)
          if (st.size > 16 && st.size <= MAX_TRANSCRIPT_FILE_BYTES) {
            collected.push({ filePath: full, mtimeMs: st.mtimeMs, size: st.size })
          }
        } catch {
          // Skip unreadable
        }
      }
    }
  }

  walk(rootDir, 0)
  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, MAX_SCANNED_FILES_PER_ROOT)
}

function computeCatalogId(harness: ExternalHarnessName, filePath: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${harness}:${filePath}`, "utf8")
    .digest("hex")
    .slice(0, 16)
  return `cat_${harness}_${digest}`
}

export class ExternalHarnessCatalog {
  private readonly cacheById = new Map<string, CachedCatalogEntry>()
  private readonly roots: ReadonlyArray<ExternalCatalogRoot>
  private readonly defaultCwd: string

  constructor(options?: {
    readonly homeDir?: string | undefined
    readonly roots?: ReadonlyArray<ExternalCatalogRoot> | undefined
    readonly defaultCwd?: string | undefined
  }) {
    this.roots = defaultExternalCatalogRoots(options?.homeDir, options?.roots)
    this.defaultCwd = options?.defaultCwd ?? process.cwd()
  }

  private parseOrLoadCached(
    harness: ExternalHarnessName,
    fileInfo: { readonly filePath: string; readonly mtimeMs: number; readonly size: number }
  ): ExternalCatalogSessionDetail | undefined {
    const catalogId = computeCatalogId(harness, fileInfo.filePath)
    const existing = this.cacheById.get(catalogId)
    if (
      existing &&
      existing.mtimeMs === fileInfo.mtimeMs &&
      existing.size === fileInfo.size
    ) {
      return existing.detail
    }

    let rawContent: string
    try {
      rawContent = fs.readFileSync(fileInfo.filePath, "utf8")
    } catch {
      return undefined
    }
    const converted = convertConversationImport(rawContent, {
      source: harness,
      redact: true,
      nowMs: Math.floor(fileInfo.mtimeMs)
    })
    if (!converted.ok || converted.plan.events.length === 0) {
      return undefined
    }

    const plan = converted.plan
    const isRecentlyModified = Date.now() - fileInfo.mtimeMs < 15_000
    const detail: ExternalCatalogSessionDetail = {
      catalogId,
      harness,
      title: plan.title || path.basename(fileInfo.filePath, path.extname(fileInfo.filePath)),
      cwd: plan.workspace && plan.workspace.trim().length > 0 ? plan.workspace : this.defaultCwd,
      model: plan.model || harness,
      updatedAt: new Date(fileInfo.mtimeMs).toISOString(),
      updatedAtMs: Math.floor(fileInfo.mtimeMs),
      turnCount: plan.importedTurns,
      messageCount: plan.importedMessages,
      stepCount: plan.stepCount,
      controlMode: isRecentlyModified ? "observed" : "handoff_ready",
      events: plan.events.slice(-250)
    }
    this.cacheById.set(catalogId, {
      filePath: fileInfo.filePath,
      mtimeMs: fileInfo.mtimeMs,
      size: fileInfo.size,
      detail
    })
    return detail
  }

  listSessions(options?: {
    readonly harness?: ExternalHarnessName | undefined
    readonly limit?: number | undefined
  }): ReadonlyArray<ExternalCatalogSessionSummary> {
    const maxItems = Math.min(200, Math.max(1, options?.limit ?? 60))
    const summaries: Array<ExternalCatalogSessionSummary> = []

    for (const root of this.roots) {
      if (options?.harness && root.harness !== options.harness) continue
      const files = collectRecentFiles(root.dir, root.harness, root.maxDepth ?? 4)
      for (const f of files) {
        const parsed = this.parseOrLoadCached(root.harness, f)
        if (!parsed) continue
        const { events: _events, ...summary } = parsed
        summaries.push(summary)
      }
    }

    summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return summaries.slice(0, maxItems)
  }

  getSession(catalogId: string): ExternalCatalogSessionDetail | undefined {
    const cached = this.cacheById.get(catalogId)
    if (cached) {
      try {
        const st = fs.statSync(cached.filePath)
        const refreshed = this.parseOrLoadCached(cached.detail.harness, {
          filePath: cached.filePath,
          mtimeMs: st.mtimeMs,
          size: st.size
        })
        if (refreshed) return refreshed
      } catch {
        return cached.detail
      }
    }
    this.listSessions({ limit: 200 })
    return this.cacheById.get(catalogId)?.detail
  }
}

export function buildCatalogContinuationPrompt(
  detail: ExternalCatalogSessionDetail,
  userFollowUpPrompt?: string
): string {
  const recentLines: Array<string> = []
  const slice = detail.events.slice(-24)
  for (const ev of slice) {
    if (ev.kind === "user_message" && ev.text.trim().length > 0) {
      recentLines.push(`User: ${ev.text.trim().slice(0, 1200)}`)
    } else if (ev.kind === "text_delta" && ev.text.trim().length > 0) {
      recentLines.push(`Assistant: ${ev.text.trim().slice(0, 1200)}`)
    } else if (ev.kind === "tool_call" && ev.toolName) {
      recentLines.push(`Tool (${ev.toolName}): ${(ev.toolArgs || "").slice(0, 300)}`)
    }
  }
  const followUp =
    userFollowUpPrompt && userFollowUpPrompt.trim().length > 0
      ? userFollowUpPrompt.trim()
      : "Continue from this session state and summarize what is ready or needs next action."

  return [
    `<conversation_handoff source_harness="${detail.harness}" catalog_id="${detail.catalogId}" cwd="${detail.cwd}">`,
    `Title: ${detail.title}`,
    ...recentLines,
    "</conversation_handoff>",
    "",
    followUp
  ].join("\n")
}
