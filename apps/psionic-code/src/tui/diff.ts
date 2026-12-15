/**
 * Layer 7 — Colored unified diff formatter & git diff helper for Psionic Code.
 *
 * Mirrors old Coder TUI (`diff.coax` / `ch036`) and OpenCode's diff viewer:
 * - Renders `/diff [--staged]` working-tree git diffs with semantic green `+`,
 *   red `-`, cyan `@@` hunk headers, and bold file headers.
 * - Extracts compact inline unified diff previews directly from `edit` / `write`
 *   tool call arguments to display beneath tool result trees in the TUI.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { PsionicThemeTokens } from "./theme.ts"

const execFileAsync = promisify(execFile)

const MAX_INLINE_DIFF_LINES = 14
const MAX_GIT_DIFF_LINES = 220

const EditToolDiffArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    oldString: Schema.optionalKey(Schema.String),
    newString: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String)
  })
)

export type DiffLineKind = "file" | "hunk" | "add" | "del" | "context"

export interface ClassifiedDiffLine {
  readonly kind: DiffLineKind
  readonly text: string
}

export function classifyDiffLine(line: string): ClassifiedDiffLine {
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    line.startsWith("index ")
  ) {
    return { kind: "file", text: line }
  }
  if (line.startsWith("@@")) {
    return { kind: "hunk", text: line }
  }
  if (line.startsWith("+")) {
    return { kind: "add", text: line }
  }
  if (line.startsWith("-")) {
    return { kind: "del", text: line }
  }
  return { kind: "context", text: line }
}

export function buildInlineDiffFromToolArgs(
  toolName: string,
  rawArgs: string,
  maxLines: number = MAX_INLINE_DIFF_LINES
): ReadonlyArray<ClassifiedDiffLine> {
  if (toolName !== "edit" && toolName !== "write") return []
  const decoded = Schema.decodeOption(EditToolDiffArgsSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return []

  const lines: Array<ClassifiedDiffLine> = []
  if (toolName === "edit") {
    const oldLines = (decoded.value.oldString ?? "").split("\n")
    const newLines = (decoded.value.newString ?? "").split("\n")
    for (const l of oldLines) {
      if (lines.length >= maxLines) break
      lines.push({ kind: "del", text: `- ${l}` })
    }
    for (const l of newLines) {
      if (lines.length >= maxLines) break
      lines.push({ kind: "add", text: `+ ${l}` })
    }
    const total = oldLines.length + newLines.length
    if (total > maxLines) {
      lines.push({ kind: "context", text: `… (+${total - maxLines} more diff lines)` })
    }
    return lines
  }

  // `write` tool preview
  const written = (decoded.value.content ?? "").split("\n")
  const limit = Math.min(written.length, Math.min(8, maxLines))
  for (let i = 0; i < limit; i += 1) {
    lines.push({ kind: "add", text: `+ ${written[i] ?? ""}` })
  }
  if (written.length > limit) {
    lines.push({ kind: "context", text: `… (+${written.length - limit} more lines written)` })
  }
  return lines
}

export async function readWorkspaceGitDiff(
  cwd: string,
  options: { readonly staged?: boolean | undefined; readonly maxLines?: number | undefined } = {}
): Promise<{
  readonly ok: boolean
  readonly lines: ReadonlyArray<ClassifiedDiffLine>
  readonly summary: string
}> {
  const args = options.staged ? ["diff", "--staged", "--no-color"] : ["diff", "--no-color"]
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024
    })
    const trimmed = stdout.trimEnd()
    if (trimmed.length === 0) {
      return {
        ok: true,
        lines: [],
        summary: options.staged ? "No staged changes." : "Working tree clean (no unstaged diff)."
      }
    }
    const rawLines = trimmed.split("\n")
    const limit = options.maxLines ?? MAX_GIT_DIFF_LINES
    const sliced = rawLines.slice(0, limit).map(classifyDiffLine)
    if (rawLines.length > limit) {
      sliced.push({
        kind: "context",
        text: `… [truncated ${rawLines.length - limit} additional diff lines]`
      })
    }
    let added = 0
    let removed = 0
    for (const l of rawLines) {
      if (l.startsWith("+") && !l.startsWith("+++ ")) added += 1
      else if (l.startsWith("-") && !l.startsWith("--- ")) removed += 1
    }
    return {
      ok: true,
      lines: sliced,
      summary: `${options.staged ? "Staged" : "Working tree"} diff: +${added} -${removed} (${rawLines.length} lines)`
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, lines: [], summary: `git diff failed: ${msg}` }
  }
}

export function createDiffBlockRenderable(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  lines: ReadonlyArray<ClassifiedDiffLine>,
  options: { readonly indentLeft?: number | undefined } = {}
): BoxRenderable {
  const box = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    paddingLeft: options.indentLeft ?? 3,
    paddingRight: 1
  })

  for (const item of lines) {
    if (item.kind === "file") {
      box.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(item.text))}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (item.kind === "hunk") {
      box.add(
        new TextRenderable(renderer, {
          content: item.text,
          fg: theme.syntax.type,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (item.kind === "add") {
      box.add(
        new TextRenderable(renderer, {
          content: item.text,
          fg: theme.feedback.success,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (item.kind === "del") {
      box.add(
        new TextRenderable(renderer, {
          content: item.text,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      box.add(
        new TextRenderable(renderer, {
          content: item.text.length > 0 ? item.text : " ",
          fg: theme.text.muted,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  }

  return box
}
