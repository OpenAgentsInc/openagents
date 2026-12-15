/**
 * Layer 7 — Interactive `/` slash command palette and `@` fuzzy workspace file
 * mention autocomplete for Psionic Code's composer (OpenCode & Claude Code parity).
 */
import fs from "node:fs"
import path from "node:path"
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import {
  buildTBenchArgPopoverItems,
  detectTBenchArgTrigger,
  type ComposerTBenchTaskOption
} from "@openagentsinc/shared/composer-tbench.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface SlashCommandDescriptor {
  readonly name: string
  readonly argsHint?: string | undefined
  readonly description: string
  readonly submitImmediately?: boolean | undefined
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<SlashCommandDescriptor> = [
  { name: "help", description: "Show all available commands", submitImmediately: true },
  { name: "model", argsHint: "[id|#]", description: "List or switch Cloud & Local models" },
  { name: "mode", argsHint: "[auto|cloud|local]", description: "Switch execution mode" },
  {
    name: "resume",
    argsHint: "[id|#]",
    description: "Open interactive session picker or resume by ID",
    submitImmediately: true
  },
  { name: "sessions", description: "List saved sessions for this folder", submitImmediately: true },
  { name: "fork", description: "Fork conversation into a new session", submitImmediately: true },
  { name: "compact", argsHint: "[focus]", description: "Condense conversation history" },
  { name: "find", argsHint: "<text>", description: "Search lines in current transcript" },
  {
    name: "diff",
    argsHint: "[--staged]",
    description: "Show colored workspace git diff",
    submitImmediately: true
  },
  {
    name: "bench",
    argsHint: "[task|list|random|load|verify|status|reset|stop|sync]",
    description: "Run Terminal-Bench tasks live in Docker (alias: /tbench)"
  },
  {
    name: "tbench",
    argsHint: "[task|list|random|load|verify|status|reset|stop|sync]",
    description: "Run Terminal-Bench tasks live in Docker (TB 4.1 & TB 2.0)"
  },
  {
    name: "rsi",
    argsHint: "[objective|status|scorecard|run-shift|pause|resume|cap|mine|clear]",
    description: "Recursively self-improve a repo, agent, operator, or workflow"
  },
  {
    name: "export",
    argsHint: "[path] [--atif|--jsonl|--md]",
    description: "Export session as ATIF-v1.8 (or JSONL / Markdown)"
  },
  { name: "theme", argsHint: "<dark|light|none>", description: "Switch TUI color theme" },
  { name: "harness", argsHint: "[profile]", description: "Switch PQ4A decoder harness profile" },
  {
    name: "decision",
    argsHint: "[status|on|off|layout|url|receipts]",
    description: "Configure Nemotron-3.5-Decision safety & routing gate"
  },
  {
    name: "effort",
    argsHint: "[off|low|medium|high|xhigh|auto]",
    description: "Set reasoning level for cloud & local models"
  },
  { name: "tools", description: "List active workspace tools", submitImmediately: true },
  {
    name: "agents",
    argsHint: "[model|effort <value>]",
    description: "List subagents or set default subagent model/effort",
    submitImmediately: true
  },
  { name: "mcp", argsHint: "[connect|disconnect]", description: "Manage MCP servers & tools" },
  {
    name: "skills",
    description: "List discovered skills & custom commands",
    submitImmediately: true
  },
  {
    name: "goal",
    argsHint: "[<objective>|edit|pause|resume|clear]",
    description: "Run an autonomous multi-turn thread goal (Codex parity)"
  },
  {
    name: "persistent",
    argsHint: "[on|off|status]",
    description: "Toggle persistent proactivity & continuation mode",
    submitImmediately: true
  },
  { name: "todos", description: "Show current session todo checklist", submitImmediately: true },
  { name: "perm", argsHint: "[auto|plan|ask]", description: "Switch permission mode (Shift+Tab)" },
  { name: "checkpoint", argsHint: "[label]", description: "Save a git workspace checkpoint" },
  { name: "checkpoints", description: "List saved git checkpoints", submitImmediately: true },
  { name: "undo", argsHint: "[id]", description: "Restore workspace to latest git checkpoint" },
  { name: "login", argsHint: "[email|key]", description: "Log in to OpenAgents Cloud" },
  { name: "logout", description: "Log out of OpenAgents Cloud", submitImmediately: true },
  { name: "whoami", description: "Show account and credits", submitImmediately: true },
  { name: "status", description: "Show active mode, model, and endpoint", submitImmediately: true },
  { name: "usage", description: "Show token & context counts", submitImmediately: true },
  { name: "log", description: "Show session JSONL log path", submitImmediately: true },
  { name: "clear", description: "Clear conversation history", submitImmediately: true },
  { name: "exit", description: "Quit Psionic Code", submitImmediately: true }
]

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

const MAX_INDEXED_FILES = 1_500
const FILE_INDEX_TTL_MS = 15_000

export class WorkspaceFileIndex {
  private readonly cwd: string
  private cachedFiles: Array<string> = []
  private cachedAt = 0

  constructor(cwd: string) {
    this.cwd = path.resolve(cwd)
  }

  getFiles(): ReadonlyArray<string> {
    const now = Date.now()
    if (this.cachedFiles.length > 0 && now - this.cachedAt < FILE_INDEX_TTL_MS) {
      return this.cachedFiles
    }
    const files: Array<string> = []
    const walk = (dir: string, depth: number): void => {
      if (depth > 6 || files.length >= MAX_INDEXED_FILES) return
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (files.length >= MAX_INDEXED_FILES) break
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
    readonly limit?: number | undefined
  } = {}
): ReadonlyArray<AutocompleteItem> {
  const limit = options.limit ?? 7
  const commands = options.commands ?? BUILTIN_SLASH_COMMANDS

  // Mode 0: Terminal-Bench task/subcommand argument completion (`/bench fix`, `/tbench load db`)
  const tbenchTrigger = detectTBenchArgTrigger(inputText)
  if (tbenchTrigger) {
    const scoreFn = (candidate: string, rawQuery: string): number | null => {
      const score = fuzzyScore(candidate, rawQuery)
      return score > 0 ? 100 - score : null
    }
    const items = buildTBenchArgPopoverItems({
      query: tbenchTrigger.query,
      suiteFilter: tbenchTrigger.suiteFilter,
      taskOnly: tbenchTrigger.taskOnly,
      tbenchTasks: options.tbenchTasks,
      limit,
      scoreFn
    })
    return items.map((item) => {
      const token = item.kind === "tbench-task" ? item.slug : item.subcommand
      const trailingSpace = item.kind === "tbench-subcommand" && item.trailingSpace === true
      return {
        kind: "slash" as const,
        label: item.label,
        detail: item.detail,
        replacement: trailingSpace ? `${token} ` : token,
        replaceStart: tbenchTrigger.rangeStart,
        replaceEnd: tbenchTrigger.rangeEnd,
        submitImmediately: !trailingSpace
      }
    })
  }

  // Mode 1: Slash command completion at start of single-line input (`/comp`)
  if (inputText.startsWith("/") && !inputText.includes("\n") && !inputText.includes(" ")) {
    const query = inputText.slice(1)
    const scored: Array<{ readonly score: number; readonly cmd: SlashCommandDescriptor }> = []
    for (const cmd of commands) {
      const score = fuzzyScore(cmd.name, query)
      if (score > 0) {
        scored.push({ score, cmd })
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

  const maxLabel = Math.min(34, Math.max(14, ...items.map((item) => item.label.length + 2)))
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!item) continue
    const selected = i === selectedIndex
    const prefix = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const paddedLabel = item.label.padEnd(maxLabel, " ")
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
