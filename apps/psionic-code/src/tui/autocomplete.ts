/**
 * Layer 7 — Interactive `/` slash command palette and `@` fuzzy workspace file
 * mention autocomplete for Psionic Code's composer (OpenCode & Claude Code parity).
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { BUILTIN_COMMANDS, type CommandDescriptor } from "../contracts/command.ts"
import type { AvailableModelOption } from "../chat/provider.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface SlashCommandDescriptor {
  readonly name: string
  readonly argsHint?: string | undefined
  readonly description: string
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly submitImmediately?: boolean | undefined
}

function toSlashCommandDescriptor(cmd: CommandDescriptor): SlashCommandDescriptor {
  return {
    name: cmd.name,
    ...(cmd.argumentHint ? { argsHint: cmd.argumentHint } : {}),
    description: cmd.description,
    ...(cmd.aliases && cmd.aliases.length > 0 ? { aliases: cmd.aliases } : {}),
    ...(cmd.submitImmediately === true ? { submitImmediately: true } : {})
  }
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<SlashCommandDescriptor> =
  BUILTIN_COMMANDS.map(toSlashCommandDescriptor)

export interface AutocompleteItem {
  readonly kind: "slash" | "file"
  readonly label: string
  readonly detail: string
  readonly replacement: string
  readonly replaceStart: number
  readonly replaceEnd: number
  readonly submitImmediately: boolean
}

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache",
  ".venv",
  "__pycache__"
])

const execFileAsync = promisify(execFile)

const MAX_INDEXED_FILES = 2_500
const FILE_INDEX_TTL_MS = 15_000
const GIT_LS_FILES_TIMEOUT_MS = 4_000

async function listFilesViaGitAsync(cwd: string, maxFiles: number): Promise<Array<string> | undefined> {
  try {
    const res = await execFileAsync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        cwd,
        maxBuffer: 16 * 1024 * 1024,
        timeout: GIT_LS_FILES_TIMEOUT_MS
      }
    )
    const stdout = String(res.stdout ?? "")
    if (stdout.length === 0) return []
    const files: Array<string> = []
    for (const rawEntry of stdout.split("\0")) {
      if (rawEntry.length === 0) continue
      const firstSeg = rawEntry.split("/")[0] ?? ""
      if (SKIP_DIRS.has(firstSeg)) continue
      files.push(rawEntry)
      if (files.length >= maxFiles) break
    }
    files.sort()
    return files
  } catch {
    return undefined
  }
}

async function listFilesViaFsAsync(cwd: string, maxFiles: number): Promise<Array<string>> {
  const files: Array<string> = []
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: cwd, depth: 0 }]
  while (queue.length > 0 && files.length < maxFiles) {
    const current = queue.shift()!
    if (current.depth > 6) continue
    let entries: Array<fs.Dirent>
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break
      if (SKIP_DIRS.has(entry.name)) continue
      const full = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        queue.push({ dir: full, depth: current.depth + 1 })
      } else if (entry.isFile()) {
        files.push(path.relative(cwd, full))
      }
    }
  }
  files.sort()
  return files
}

export interface WorkspaceFileIndexOptions {
  readonly ttlMs?: number | undefined
  readonly maxFiles?: number | undefined
  readonly useGit?: boolean | undefined
}

export class WorkspaceFileIndex {
  private readonly cwd: string
  private readonly ttlMs: number
  private readonly maxFiles: number
  private readonly useGit: boolean
  private cachedFiles: Array<string> = []
  private cachedAt = 0
  private inFlight: Promise<ReadonlyArray<string>> | undefined
  private readonly updateListeners = new Set<() => void>()

  constructor(cwd: string, options: WorkspaceFileIndexOptions = {}) {
    this.cwd = path.resolve(cwd)
    this.ttlMs = options.ttlMs ?? FILE_INDEX_TTL_MS
    this.maxFiles = options.maxFiles ?? MAX_INDEXED_FILES
    this.useGit = options.useGit ?? true
  }

  isWarm(now: number = Date.now()): boolean {
    return this.cachedAt > 0 && now - this.cachedAt < this.ttlMs
  }

  isRefreshing(): boolean {
    return this.inFlight !== undefined
  }

  invalidate(): void {
    this.cachedAt = 0
  }

  /**
   * Non-blocking async refresh using `git ls-files` with async `fs.promises.readdir`
   * fallback. Deduplicates concurrent callers and caches results for `ttlMs`.
   */
  warmAsync(options?: { readonly force?: boolean | undefined }): Promise<ReadonlyArray<string>> {
    const now = Date.now()
    if (!options?.force && this.isWarm(now)) {
      return Promise.resolve(this.cachedFiles)
    }
    if (this.inFlight) {
      return this.inFlight
    }
    const task = (async (): Promise<ReadonlyArray<string>> => {
      const viaGit = this.useGit ? await listFilesViaGitAsync(this.cwd, this.maxFiles) : undefined
      const files = viaGit ?? (await listFilesViaFsAsync(this.cwd, this.maxFiles))
      this.cachedFiles = files
      this.cachedAt = Date.now()
      return this.cachedFiles
    })().finally(() => {
      this.inFlight = undefined
      if (this.updateListeners.size > 0) {
        const listeners = [...this.updateListeners]
        this.updateListeners.clear()
        for (const fn of listeners) {
          fn()
        }
      }
    })
    this.inFlight = task
    return task
  }

  /**
   * Non-blocking synchronous cache lookup for the UI thread. Never blocks on
   * filesystem I/O; triggers a background `warmAsync()` when stale or cold and
   * invokes `onUpdated` once fresh results land.
   */
  querySync(
    query?: string,
    options?: { readonly limit?: number | undefined; readonly onUpdated?: (() => void) | undefined }
  ): ReadonlyArray<string> {
    if (!this.isWarm()) {
      if (options?.onUpdated) {
        this.updateListeners.add(options.onUpdated)
      }
      void this.warmAsync()
    }
    if (!query || query.trim().length === 0) {
      return options?.limit !== undefined
        ? this.cachedFiles.slice(0, options.limit)
        : this.cachedFiles
    }
    const scored: Array<{ readonly score: number; readonly file: string }> = []
    for (const file of this.cachedFiles) {
      const score = fuzzyScore(file, query)
      if (score > 0) scored.push({ score, file })
    }
    scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length)
    const limit = options?.limit ?? scored.length
    return scored.slice(0, limit).map((s) => s.file)
  }

  /**
   * Legacy synchronous accessor retained for non-UI callers/tests.
   * Interactive TUI callers should use `warmAsync()` + `querySync()`.
   */
  getFiles(): ReadonlyArray<string> {
    const now = Date.now()
    if (this.cachedFiles.length > 0 && now - this.cachedAt < this.ttlMs) {
      return this.cachedFiles
    }
    const files: Array<string> = []
    const walk = (dir: string, depth: number): void => {
      if (depth > 6 || files.length >= this.maxFiles) return
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (files.length >= this.maxFiles) break
        if (SKIP_DIRS.has(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full, depth + 1)
        } else if (entry.isFile()) {
          files.push(path.relative(this.cwd, full))
        }
      }
    }
    walk(this.cwd, 0)
    files.sort()
    this.cachedFiles = files
    this.cachedAt = now
    return files
  }
}

function fuzzyScore(candidate: string, query: string): number {
  if (query.length === 0) return 1
  const lowerCand = candidate.toLowerCase()
  const lowerQuery = query.toLowerCase()
  if (lowerCand === lowerQuery) return 100
  if (lowerCand.startsWith(lowerQuery)) return 80
  const baseName = path.basename(lowerCand)
  if (baseName.startsWith(lowerQuery)) return 70
  const idx = lowerCand.indexOf(lowerQuery)
  if (idx >= 0) return 50 - Math.min(20, idx)
  // Ordered subsequence match
  let qi = 0
  for (let ci = 0; ci < lowerCand.length && qi < lowerQuery.length; ci += 1) {
    if (lowerCand[ci] === lowerQuery[qi]) qi += 1
  }
  return qi === lowerQuery.length ? 20 : 0
}

export function computeAutocompleteItems(
  inputText: string,
  options: {
    readonly commands?: ReadonlyArray<SlashCommandDescriptor> | undefined
    readonly workspaceFiles?: ReadonlyArray<string> | undefined
    readonly tbenchTasks?: ReadonlyArray<ComposerTBenchTaskOption> | undefined
    readonly models?: ReadonlyArray<AvailableModelOption> | undefined
    readonly activeModel?: { readonly id: string; readonly baseUrl: string } | undefined
    readonly limit?: number | undefined
  } = {}
): ReadonlyArray<AutocompleteItem> {
  const limit = options.limit ?? 7
  const commands = options.commands ?? BUILTIN_SLASH_COMMANDS

  // Mode 0b: Interactive `/model ` argument picker popover
  const modelMatch = /^\/models?\s+(.*)$/i.exec(inputText)
  const visibleModels =
    options.models && !cloudCapabilities.cloudEnabled
      ? options.models.filter(
          (m) =>
            m.status !== "cloud" &&
            (m.provider === "psionic" ||
              m.provider === "local" ||
              m.provider.startsWith("psionic-")) &&
            isStrictLoopbackUrl(m.baseUrl)
        )
      : options.models
  if (modelMatch && !inputText.includes("\n") && visibleModels && visibleModels.length > 0) {
    const query = (modelMatch[1] ?? "").trim()
    const formatModelItem = (model: AvailableModelOption, index: number): AutocompleteItem => {
      const isActive =
        options.activeModel !== undefined &&
        options.activeModel.id === model.id &&
        options.activeModel.baseUrl === model.baseUrl
      const statusTag =
        model.status === "local-installed" ? `${model.provider} · auto-boot` : model.provider
      const detail =
        model.label !== model.id ? `${model.label} [${statusTag}]` : `[${statusTag}]`
      const hasDuplicateId = visibleModels.filter((m) => m.id === model.id).length > 1
      return {
        kind: "slash" as const,
        label: isActive ? `* ${index + 1}. ${model.id}` : `${index + 1}. ${model.id}`,
        detail,
        replacement: hasDuplicateId ? `/model ${index + 1}` : `/model ${model.id}`,
        replaceStart: 0,
        replaceEnd: inputText.length,
        submitImmediately: true
      }
    }

    // Pure numeric queries (e.g. `/model 4`) match `/model`'s 1-based catalog index
    // verbatim instead of fuzzy-matching digits inside model IDs/aliases like `pq4a`.
    if (/^\d+$/.test(query)) {
      const idx = Number.parseInt(query, 10) - 1
      if (idx >= 0 && idx < visibleModels.length) {
        return [formatModelItem(visibleModels[idx]!, idx)]
      }
      return []
    }

    const scored: Array<{
      readonly score: number
      readonly index: number
      readonly model: AvailableModelOption
    }> = []
    for (let i = 0; i < visibleModels.length; i += 1) {
      const model = visibleModels[i]!
      if (query.length === 0) {
        scored.push({ score: 1, index: i, model })
        continue
      }
      const candidates = [
        model.id,
        model.label,
        model.provider,
        `${model.provider}/${model.id}`,
        ...(model.aliases ?? [])
      ]
      let best = 0
      for (const cand of candidates) {
        const s = fuzzyScore(cand, query)
        if (s > best) best = s
      }
      if (best > 0) {
        scored.push({ score: best, index: i, model })
      }
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    const modelLimit = Math.max(limit, 10)
    return scored.slice(0, modelLimit).map(({ model, index }) => formatModelItem(model, index))
  }

  // Mode 0: Dev-only Terminal-Bench task/subcommand argument completion (gated via #capabilities/tbench)
  if (tbenchCapabilities.tbenchEnabled) {
    const scoreFn = (candidate: string, rawQuery: string): number | null => {
      const score = fuzzyScore(candidate, rawQuery)
      return score > 0 ? 100 - score : null
    }
    const tbItems = tbenchCapabilities.buildTBenchAutocompleteItems(
      inputText,
      options.tbenchTasks,
      limit,
      scoreFn
    )
    if (tbItems) {
      return tbItems.map((item) => ({
        kind: "slash" as const,
        label: item.label,
        detail: item.detail,
        replacement: item.replacement,
        replaceStart: item.replaceStart,
        replaceEnd: item.replaceEnd,
        submitImmediately: item.submitImmediately
      }))
    }
  }

  // Mode 1: Slash command completion at start of single-line input (`/comp`)
  if (inputText.startsWith("/") && !inputText.includes("\n") && !inputText.includes(" ")) {
    const query = inputText.slice(1)
    const scored: Array<{ readonly score: number; readonly cmd: SlashCommandDescriptor }> = []
    for (const cmd of commands) {
      let bestScore = fuzzyScore(cmd.name, query)
      if (cmd.aliases) {
        for (const alias of cmd.aliases) {
          const aliasScore = fuzzyScore(alias, query)
          if (aliasScore > bestScore) bestScore = aliasScore
        }
      }
      if (bestScore > 0) {
        scored.push({ score: bestScore, cmd })
      }
    }
    scored.sort((a, b) => b.score - a.score || a.cmd.name.localeCompare(b.cmd.name))
    return scored.slice(0, limit).map(({ cmd }) => ({
      kind: "slash",
      label: cmd.argsHint ? `/${cmd.name} ${cmd.argsHint}` : `/${cmd.name}`,
      detail: cmd.description,
      replacement: cmd.submitImmediately ? `/${cmd.name}` : `/${cmd.name} `,
      replaceStart: 0,
      replaceEnd: inputText.length,
      submitImmediately: cmd.submitImmediately === true
    }))
  }

  // Mode 2: `@path` file mention at the tail of input
  const mentionMatch = /(?:^|[\s([{"'])(@([A-Za-z0-9._/-]*))$/.exec(inputText)
  if (mentionMatch && options.workspaceFiles && options.workspaceFiles.length > 0) {
    const token = mentionMatch[1] ?? ""
    const query = mentionMatch[2] ?? ""
    const replaceStart = inputText.length - token.length
    const scored: Array<{ readonly score: number; readonly file: string }> = []
    for (const file of options.workspaceFiles) {
      const score = fuzzyScore(file, query)
      if (score > 0) {
        scored.push({ score, file })
      }
    }
    scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length)
    return scored.slice(0, limit).map(({ file }) => ({
      kind: "file",
      label: `@${file}`,
      detail: path.dirname(file) === "." ? "root" : path.dirname(file),
      replacement: `@${file} `,
      replaceStart,
      replaceEnd: inputText.length,
      submitImmediately: false
    }))
  }

  return []
}

export function applyAutocompleteItem(inputText: string, item: AutocompleteItem): string {
  return `${inputText.slice(0, item.replaceStart)}${item.replacement}${inputText.slice(item.replaceEnd)}`
}

export function renderAutocompletePopup(
  renderer: CliRenderer,
  popupBox: BoxRenderable,
  theme: PsionicThemeTokens,
  items: ReadonlyArray<AutocompleteItem>,
  selectedIndex: number
): void {
  for (const child of [...popupBox.getChildren()]) {
    popupBox.remove(child)
  }
  if (items.length === 0) {
    popupBox.border = false
    return
  }

  popupBox.border = ["top"]
  popupBox.borderStyle = "single"
  popupBox.borderColor = theme.border.subtle

  const maxLabel = Math.min(38, Math.max(14, ...items.map((item) => item.label.length + 2)))
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!item) continue
    const selected = i === selectedIndex
    const prefix = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const paddedLabel =
      item.label.length >= maxLabel ? `${item.label}  ` : item.label.padEnd(maxLabel, " ")
    const prefixColor = selected ? theme.text.accent : theme.text.muted
    const labelColor = selected ? theme.text.primary : theme.text.secondary
    const detailColor = selected ? theme.text.secondary : theme.text.muted

    popupBox.add(
      new TextRenderable(renderer, {
        content: selected
          ? t`${fg(prefixColor)(prefix)}${bold(fg(labelColor)(paddedLabel))}${fg(detailColor)(item.detail)}`
          : t`${fg(prefixColor)(prefix)}${fg(labelColor)(paddedLabel)}${fg(detailColor)(item.detail)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
