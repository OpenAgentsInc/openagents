import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ActivityItem } from "@openagentsinc/shared/wire.ts"
import { CopyButton } from "../Button.ts"
import { DiffView, parseUnifiedDiffLines } from "../DiffView.ts"
import { ExecutionRail, railTitleWords, type RailStepState } from "../ExecutionRail.ts"
import { Icon, type IconName } from "../Icon.ts"
import { MarkdownView } from "../Markdown.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

// ---- Desktop activity formatting & classification helpers ----

export type ActivityCategory =
  | "thought"
  | "said"
  | "exec"
  | "read"
  | "edit"
  | "write"
  | "search"
  | "glob"
  | "web"
  | "subagent"

export interface ClassifiedActivityRow {
  readonly category: ActivityCategory
  readonly icon: IconName
  readonly verb: string
  readonly target: string
  readonly fullTarget: string
  readonly call: string
  readonly path: string
  readonly output: string
  readonly diff: string
  readonly diffAdded: number
  readonly diffRemoved: number
  readonly failed: boolean
  readonly running: boolean
  readonly statusTag: string
  readonly timedLabel: string
  readonly subagentId?: string | undefined
  readonly subagentWorktree?: string | undefined
  readonly subagentToolCount?: number | undefined
  readonly subagentAction?: string | undefined
}

const THOUGHT_FOLD_LINES = 6
const OUTPUT_FOLD_LINES = 10

const singleLine = (value: string): string =>
  value.replace(/\s+/g, " ").trim()

const pathBasename = (filePath: string): string => {
  const trimmed = filePath.trim()
  const idx = trimmed.lastIndexOf("/")
  return idx >= 0 && idx + 1 < trimmed.length ? trimmed.slice(idx + 1) : trimmed
}

const hasPathDir = (filePath: string): boolean => {
  const trimmed = filePath.trim()
  const idx = trimmed.lastIndexOf("/")
  return idx > 0 && idx + 1 < trimmed.length
}

/**
 * Matches Desktop `app_is_diff` (`components/app/diff.coax`): detects a unified
 * diff by looking for a hunk header (`@@ -`) or `diff --git ` within the first 12 lines.
 */
export const isUnifiedDiffText = (text: string): boolean => {
  if (text.length === 0) return false
  const lines = text.split("\n")
  const limit = Math.min(lines.length, 12)
  for (let i = 0; i < limit; i += 1) {
    const ln = lines[i]!
    if (ln.startsWith("@@ -") || ln.startsWith("diff --git ")) return true
  }
  return false
}

const computeDiffCounts = (
  patch: string
): { readonly added: number; readonly removed: number } => {
  let added = 0
  let removed = 0
  for (const line of parseUnifiedDiffLines(patch)) {
    if (line.kind === "add") added += 1
    else if (line.kind === "del") removed += 1
  }
  return { added, removed }
}

/**
 * Formats seconds as Desktop `app_act_elapsed`: `9s`, `1m 5s`, `2h 3m`, `1d 4h`.
 */
export const formatElapsedSeconds = (seconds: number): string => {
  const v = Math.max(0, Math.floor(seconds))
  const minute = 60
  const hour = 3600
  const day = 86400
  if (v < minute) return `${v}s`
  if (v < hour) return `${Math.floor(v / minute)}m ${v % minute}s`
  if (v < day) return `${Math.floor(v / hour)}h ${Math.floor((v % hour) / minute)}m`
  return `${Math.floor(v / day)}d ${Math.floor((v % day) / hour)}h`
}

const formatTimedLabel = (item: ActivityItem): string => {
  if (item.durationMs === undefined || item.durationMs < 1000) return ""
  return formatElapsedSeconds(Math.floor(item.durationMs / 1000))
}

const capitalizeBadge = (raw: string): string => {
  const clean = raw.trim()
  if (clean.length === 0) return ""
  return clean[0]!.toUpperCase() + clean.slice(1)
}

const extractSubagentSessionId = (output: string): string => {
  const m = output.match(/sessionID:\s*(ses_[a-zA-Z0-9_-]+)/)
  return m?.[1] ?? ""
}

const compactActionSnippet = (raw: string, maxLen = 40): string => {
  const one = singleLine(raw)
  if (one.length <= maxLen) return one
  return `${one.slice(0, maxLen - 1)}…`
}

const classifySubagentItem = (
  item: ActivityItem,
  running: boolean,
  timedLabel: string
): ClassifiedActivityRow => {
  const rawOut = item.output ?? ""
  const subagentId = (item.subagentId ?? "").trim() || extractSubagentSessionId(rawOut)
  const normStatus = (item.status ?? "").trim().toLowerCase()
  const isRunning = running || normStatus === "running"
  const isWaiting = isRunning && item.waitingPermission === true
  const isStopped =
    !isRunning &&
    (item.interrupted === true || normStatus === "stopped" || normStatus === "cancelled")
  const isFailed =
    !isRunning &&
    (normStatus === "failed" ||
      normStatus === "error" ||
      (item.exit !== undefined && item.exit !== null && item.exit !== 0))

  const verb = isWaiting
    ? "Waiting for approval"
    : isRunning
      ? "Running subagent"
      : isFailed
        ? "Subagent failed"
        : isStopped
          ? "Stopped subagent"
          : "Ran a subagent"

  const badge = capitalizeBadge(item.agent ?? "")
  const rawDesc =
    (item.description ?? "").trim() ||
    ((item.command ?? "").startsWith("subagent ")
      ? (item.command ?? "").slice("subagent ".length).trim()
      : (item.command ?? "").trim()) ||
    "Subagent"
  const desc = singleLine(rawDesc)
  const target = badge.length > 0 && !desc.toLowerCase().startsWith(badge.toLowerCase())
    ? `${badge} · ${desc}`
    : desc

  const dir = (item.directory ?? "").trim()
  const worktree = dir.length > 0 ? pathBasename(dir) : ""
  const toolCount =
    typeof item.toolCount === "number" && Number.isFinite(item.toolCount) && item.toolCount > 0
      ? Math.trunc(item.toolCount)
      : 0
  const currentAction = (item.currentAction ?? "").trim()
  const statusTag = isFailed
    ? "failed"
    : isStopped
      ? "stopped"
      : isWaiting
        ? "approval needed"
        : isRunning && currentAction.length > 0
          ? compactActionSnippet(currentAction)
          : ""

  return {
    category: "subagent",
    icon: "bot",
    verb,
    target,
    fullTarget: rawDesc,
    call: "",
    path: dir,
    output: rawOut,
    diff: "",
    diffAdded: 0,
    diffRemoved: 0,
    failed: isFailed,
    running: isRunning,
    statusTag,
    timedLabel,
    ...(subagentId.length > 0 ? { subagentId } : {}),
    ...(worktree.length > 0 ? { subagentWorktree: worktree } : {}),
    ...(toolCount > 0 ? { subagentToolCount: toolCount } : {}),
    ...(currentAction.length > 0 ? { subagentAction: currentAction } : {})
  }
}

/**
 * Classifies one `ActivityItem` into Desktop's exact visual row representation
 * (matching `cp_act_row` and `cp_act_edit` in `page/layout/conversation.coax`).
 */
export const classifyActivityItem = (item: ActivityItem): ClassifiedActivityRow => {
  const running = item.running === true
  const timedLabel = formatTimedLabel(item)

  if (item.kind === "thought") {
    return {
      category: "thought",
      icon: "brain",
      verb: "Thought process",
      target: "",
      fullTarget: "",
      call: "",
      path: "",
      output: item.text ?? "",
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed: false,
      running,
      statusTag: "",
      timedLabel
    }
  }

  if (item.kind === "said") {
    return {
      category: "said",
      icon: "message-square",
      verb: "Agent message",
      target: "",
      fullTarget: "",
      call: "",
      path: "",
      output: item.text ?? "",
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed: false,
      running,
      statusTag: "",
      timedLabel
    }
  }

  if (item.kind === "view") {
    const fullPath = (item.path ?? "").trim()
    const interrupted = !running && item.interrupted === true
    const failed = interrupted || item.found === false
    const output = item.output ?? (interrupted ? "Interrupted before finishing." : failed ? "No such file." : "")
    return {
      category: "read",
      icon: "file-text",
      verb: running ? "Reading" : interrupted ? "Interrupted" : "Read",
      target: pathBasename(fullPath),
      fullTarget: fullPath,
      call: hasPathDir(fullPath) ? fullPath : "",
      path: failed ? "" : fullPath,
      output,
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed,
      running,
      statusTag: interrupted ? "interrupted" : failed ? "not found" : "",
      timedLabel
    }
  }

  if (item.kind === "subagent") {
    return classifySubagentItem(item, running, timedLabel)
  }

  // item.kind === "command"
  const rawCmd = item.command ?? ""
  if (rawCmd.startsWith("subagent ") && rawCmd.length > 9) {
    return classifySubagentItem(item, running, timedLabel)
  }
  const rawOut = item.output ?? ""
  const interrupted = !running && item.interrupted === true
  const timedOut = item.timedOut === true
  const exitCode = item.exit ?? null
  const failed = interrupted || timedOut || (exitCode !== null && exitCode !== 0)
  const statusTag = interrupted
    ? "interrupted"
    : timedOut
      ? "timeout"
      : failed && exitCode !== null
        ? `exit ${exitCode}`
        : ""

  // ACP / worker "Read PATH"
  if (rawCmd.startsWith("Read ") && rawCmd.length > 5) {
    const fullPath = rawCmd.slice(5).trim()
    return {
      category: "read",
      icon: "file-text",
      verb: running ? "Reading" : "Read",
      target: pathBasename(fullPath),
      fullTarget: fullPath,
      call: hasPathDir(fullPath) ? fullPath : "",
      path: failed ? "" : fullPath,
      output: rawOut,
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed,
      running,
      statusTag,
      timedLabel
    }
  }

  // Edit / Write ("edit PATH", "Edit PATH", "write PATH", "Write PATH")
  const isEdit = (rawCmd.startsWith("edit ") || rawCmd.startsWith("Edit ")) && rawCmd.length > 5
  const isWrite = (rawCmd.startsWith("write ") || rawCmd.startsWith("Write ")) && rawCmd.length > 6
  if (isEdit || isWrite) {
    const fullPath = rawCmd.slice(isWrite ? 6 : 5).trim()
    const verb = failed
      ? isWrite
        ? "Could not write"
        : "Could not edit"
      : running
        ? isWrite
          ? "Writing"
          : "Editing"
        : isWrite
          ? "Wrote"
          : "Edited"
    const hasDiff = !failed && !running && isUnifiedDiffText(rawOut)
    const counts = hasDiff ? computeDiffCounts(rawOut) : { added: 0, removed: 0 }
    return {
      category: isWrite ? "write" : "edit",
      icon: isWrite ? "file-text" : "square-pen",
      verb,
      target: pathBasename(fullPath),
      fullTarget: fullPath,
      call: hasDiff ? "" : hasPathDir(fullPath) ? fullPath : "",
      path: failed ? "" : fullPath,
      output: hasDiff ? "" : rawOut,
      diff: hasDiff ? rawOut : "",
      diffAdded: counts.added,
      diffRemoved: counts.removed,
      failed,
      running,
      statusTag: hasDiff ? "" : statusTag,
      timedLabel
    }
  }

  // Grep ("Grep PATTERN")
  if (rawCmd.startsWith("Grep ") && rawCmd.length > 5) {
    const pattern = rawCmd.slice(5).trim()
    return {
      category: "search",
      icon: "search",
      verb: running ? "Searching" : "Searched",
      target: singleLine(pattern),
      fullTarget: pattern,
      call: pattern.includes("\n") ? rawCmd : "",
      path: "",
      output: rawOut,
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed,
      running,
      statusTag,
      timedLabel
    }
  }

  // Glob ("Glob PATTERN")
  if (rawCmd.startsWith("Glob ") && rawCmd.length > 5) {
    const pattern = rawCmd.slice(5).trim()
    return {
      category: "glob",
      icon: "folder",
      verb: running ? "Finding files" : "Found files",
      target: singleLine(pattern),
      fullTarget: pattern,
      call: pattern.includes("\n") ? rawCmd : "",
      path: "",
      output: rawOut,
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed,
      running,
      statusTag,
      timedLabel
    }
  }

  // WebFetch / WebSearch
  if ((rawCmd.startsWith("WebFetch ") && rawCmd.length > 9) || (rawCmd.startsWith("WebSearch ") && rawCmd.length > 10)) {
    const isWebSearch = rawCmd.startsWith("WebSearch ")
    const targetRaw = rawCmd.slice(isWebSearch ? 10 : 9).trim()
    return {
      category: "web",
      icon: "globe",
      verb: isWebSearch
        ? running
          ? "Searching web"
          : "Searched web"
        : running
          ? "Fetching"
          : "Fetched",
      target: singleLine(targetRaw),
      fullTarget: targetRaw,
      call: targetRaw.includes("\n") ? rawCmd : "",
      path: "",
      output: rawOut,
      diff: "",
      diffAdded: 0,
      diffRemoved: 0,
      failed,
      running,
      statusTag,
      timedLabel
    }
  }

  // Generic shell command
  const compact = singleLine(rawCmd)
  return {
    category: "exec",
    icon: "terminal",
    verb: running ? "Running" : interrupted ? "Interrupted" : "Ran",
    target: compact,
    fullTarget: rawCmd,
    call: rawCmd.includes("\n") || rawCmd.length > 84 ? rawCmd : "",
    path: "",
    output: rawOut,
    diff: "",
    diffAdded: 0,
    diffRemoved: 0,
    failed,
    running,
    statusTag,
    timedLabel
  }
}

const plural = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`

/**
 * Builds the exact Desktop activity group summary line (`app_act_summary` +
 * `cp_act_group` in `components/app/activity.coax` & `conversation.coax`).
 */
export const formatActivitySummary = (
  items: ReadonlyArray<ActivityItem>,
  opts: {
    readonly live: boolean
    readonly workedSeconds?: number | null | undefined
  }
): string => {
  let thoughts = 0
  let commands = 0
  let edits = 0
  let reads = 0
  let searches = 0
  let fetches = 0
  let subagents = 0
  let failed = 0
  let interrupted = 0

  for (const item of items) {
    const row = classifyActivityItem(item)
    if (row.category === "said") continue
    if (row.category === "thought") {
      thoughts += 1
      continue
    }
    if (row.category === "exec") commands += 1
    else if (row.category === "edit" || row.category === "write") edits += 1
    else if (row.category === "read") reads += 1
    else if (row.category === "search" || row.category === "glob") searches += 1
    else if (row.category === "web") fetches += 1
    else if (row.category === "subagent") subagents += 1
    if (item.interrupted === true && !row.running) interrupted += 1
    else if (row.failed) failed += 1
  }

  const hasWorked =
    !opts.live &&
    opts.workedSeconds !== undefined &&
    opts.workedSeconds !== null &&
    opts.workedSeconds >= 0

  // Desktop `conversation.coax`: finished summary keeps "Worked for Ns" without
  // a redundant "thought process" suffix.
  if (hasWorked) {
    thoughts = 0
  }

  const parts: Array<string> = []
  if (thoughts === 1) parts.push("thought process")
  else if (thoughts > 1) parts.push(`thought ${thoughts} times`)
  if (commands > 0) parts.push(`ran ${plural(commands, "command", "commands")}`)
  if (edits > 0) parts.push(`edited ${plural(edits, "file", "files")}`)
  if (reads > 0) parts.push(`read ${plural(reads, "file", "files")}`)
  if (searches > 0) parts.push(`searched ${plural(searches, "time", "times")}`)
  if (fetches > 0) parts.push(`fetched ${plural(fetches, "page", "pages")}`)
  if (subagents === 1) parts.push("ran a subagent")
  else if (subagents > 1) parts.push(`ran ${subagents} subagents`)
  if (failed > 0) parts.push(`${failed} failed`)
  if (interrupted > 0) parts.push(`${interrupted} interrupted`)

  if (hasWorked) {
    const prefix = `Worked for ${formatElapsedSeconds(opts.workedSeconds!)}`
    return parts.length > 0 ? `${prefix} · ${parts.join(" · ")}` : prefix
  }

  if (parts.length === 0) return "Worked"
  const joined = parts.join(" · ")
  return joined[0]!.toUpperCase() + joined.slice(1)
}

const estimateProseLines = (text: string): number => {
  const normalized = text.replace(/\r\n/g, "\n").trim()
  if (normalized.length === 0) return 0
  const rawLines = normalized.split("\n")
  let lines = 0
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) {
      lines += 0.5
    } else {
      lines += Math.max(1, Math.ceil(trimmed.length / 78))
    }
  }
  return Math.max(rawLines.length, Math.round(lines))
}

const splitOutputLines = (output: string): ReadonlyArray<string> => {
  if (output.length === 0) return []
  const lines = output.replace(/\r\n/g, "\n").split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines
}

// ---- Isolated row components ----

const ActivityThoughtRowProps = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  said: Schema.Boolean,
  running: Schema.Boolean,
  hasBelow: Schema.Boolean
})

const ActivityThoughtRowModel = Schema.Struct({
  expanded: Schema.Boolean
})

const ActivityThoughtRowMessage = UiSchema.TaggedEnum({
  Toggled: {}
})

/**
 * Desktop inline thought / interim agent message row inside the activity tree:
 * - Renders Markdown prose directly inline beside its brain / chat glyph on the tree branch.
 * - Stays unclipped while actively streaming (`running: true`).
 * - Once settled, folds past 6 lines with a smooth bottom fade and a quiet
 *   "Show all N lines" / "Show fewer lines" pill toggle.
 */
const ActivityThoughtRow = Html.component({
  name: "ActivityThoughtRow",
  props: ActivityThoughtRowProps,
  model: ActivityThoughtRowModel,
  message: ActivityThoughtRowMessage
}).make({
  init: () => ({ expanded: false }),
  update: {
    Toggled: ($) => $.evolve({ expanded: !$.model.expanded })
  },
  view: (h, model) => {
    const props = h.props
    const estLines = estimateProseLines(props.text)
    const isLong = estLines > THOUGHT_FOLD_LINES
    const folded = isLong && !props.running && !model.expanded

    return h.div
      .attrs({
        "data-slot": "act-row",
        "data-kind": props.said ? "said" : "thought",
        "data-has-below": props.hasBelow ? "true" : "false",
        "data-running": props.running ? "true" : undefined,
        "data-testid": props.said ? `act-said-${props.id}` : `act-thought-${props.id}`
      })
      .children(
        h.span
          .attrs({
            "data-slot": "act-glyph",
            "data-tone": props.said ? "primary" : "muted",
            "aria-hidden": "true"
          })
          .children(
            Icon(h, {
              name: props.said ? "message-square" : "brain",
              size: 14
            })
          ),
        h.div.attrs({ "data-slot": "act-thought-body" }).children(
          h.div
            .attrs({
              "data-slot": "act-thought-prose",
              "data-folded": folded ? "true" : undefined,
              "data-said": props.said ? "true" : undefined
            })
            .children(
              MarkdownView(h, {
                content: props.text,
                className: props.said ? "oa-act-said-prose" : "oa-act-thought-prose",
                streaming: props.running
              })
            ),
          isLong && !props.running
            ? primitiveButton(h)
              .attrs({
                type: "button",
                "data-slot": "act-fold-btn",
                "aria-expanded": model.expanded ? "true" : "false",
                "data-testid": `act-thought-fold-${props.id}`
              })
              .on("click", ActivityThoughtRowMessage.Toggled())
              .children(model.expanded ? "Show fewer lines" : `Show all ${estLines} lines`)
            : null
        )
      )
  }
})

const ActivityToolRowProps = Schema.Struct({
  item: ActivityItem,
  hasBelow: Schema.Boolean,
  defaultOpen: Schema.optional(Schema.Boolean)
})

const ActivityToolRowModel = Schema.Struct({
  open: Schema.Boolean,
  outputExpanded: Schema.Boolean
})

const ActivityToolRowMessage = UiSchema.TaggedEnum({
  ToggledRow: {},
  ToggledOutput: {}
})

/**
 * Desktop activity tool row (`app_act_row`):
 * - Tree elbow + status/category glyph (spinner while running, danger tone on failure)
 * - Muted verb + single-line monospace target + right-aligned diff stats (`+N −M`),
 *   optional failure tag, and elapsed duration (`12s`).
 * - Clicking opens an inline detail panel with full call/path, syntax-clear `DiffView`
 *   for file edits, and 10-line-folded monospace output with "Show all N lines".
 */
const ActivityToolRow = Html.component({
  name: "ActivityToolRow",
  props: ActivityToolRowProps,
  model: ActivityToolRowModel,
  message: ActivityToolRowMessage
}).make({
  init: ($) => ({
    open: $.props.defaultOpen ?? false,
    outputExpanded: false
  }),
  update: {
    ToggledRow: ($) => $.evolve({ open: !$.model.open }),
    ToggledOutput: ($) => $.evolve({ outputExpanded: !$.model.outputExpanded })
  },
  view: (h, model) => {
    const item = h.props.item
    const row = classifyActivityItem(item)
    const hasDetails =
      row.call.length > 0 ||
      row.diff.length > 0 ||
      row.output.length > 0 ||
      row.failed

    const glyph = h.span
      .attrs({
        "data-slot": "act-glyph",
        "data-tone": row.failed ? "danger" : "muted",
        "aria-hidden": "true"
      })
      .children(
        Icon(h, { name: row.icon, size: 14 })
      )

    const diffStatsNode =
      row.diff.length > 0 && (row.diffAdded > 0 || row.diffRemoved > 0)
        ? h.span.attrs({ "data-slot": "act-diff-counts" }).children(
          row.diffAdded > 0
            ? h.span.attrs({ "data-slot": "act-diff-add" }).children(`+${row.diffAdded}`)
            : null,
          row.diffRemoved > 0
            ? h.span.attrs({ "data-slot": "act-diff-del" }).children(`−${row.diffRemoved}`)
            : null
        )
        : null

    const metaNodes = [
      diffStatsNode,
      row.statusTag.length > 0
        ? h.span
          .attrs({
            "data-slot": "act-meta-tag",
            "data-tone": row.failed ? "danger" : "muted"
          })
          .children(row.statusTag)
        : null,
      row.timedLabel.length > 0
        ? h.span.attrs({ "data-slot": "act-timed" }).children(row.timedLabel)
        : null
    ]

    const headerInner = [
      h.span.attrs({ "data-slot": "act-verb" }).children(row.verb),
      row.target.length > 0
        ? h.span
          .attrs({
            "data-slot": "act-target",
            title: row.fullTarget || row.target
          })
          .children(row.target)
        : null,
      h.span.attrs({ "data-slot": "act-meta" }).children(...metaNodes)
    ]

    const headerRow = hasDetails
      ? primitiveButton(h)
        .attrs({
          type: "button",
          "data-slot": "act-row-trigger",
          "aria-expanded": model.open ? "true" : "false",
          "data-testid": `act-tool-trigger-${item.id}`
        })
        .on("click", ActivityToolRowMessage.ToggledRow())
        .children(...headerInner)
      : h.div
        .attrs({ "data-slot": "act-row-line" })
        .children(...headerInner)

    const renderDetail = () => {
      const outputLines = splitOutputLines(row.output)
      const isLongOutput = outputLines.length > OUTPUT_FOLD_LINES
      const shownOutput =
        isLongOutput && !model.outputExpanded
          ? outputLines.slice(0, OUTPUT_FOLD_LINES).join("\n")
          : row.output

      return h.div
        .attrs({
          "data-slot": "act-detail",
          "data-testid": `act-tool-detail-${item.id}`
        })
        .children(
          row.call.length > 0
            ? h.div.attrs({ "data-slot": "act-detail-box" }).children(
              h.pre.attrs({ "data-slot": "act-detail-pre" }).children(row.call)
            )
            : null,
          row.diff.length > 0
            ? DiffView(h, {
              path: row.path || row.target,
              additions: row.diffAdded,
              deletions: row.diffRemoved,
              patch: row.diff,
              keyPrefix: `act-diff-${item.id}`,
              testId: `act-tool-diff-${item.id}`
            })
            : null,
          row.output.length > 0 || row.failed
            ? h.div.attrs({ "data-slot": "act-output-wrap" }).children(
              h.div
                .attrs({
                  "data-slot": "act-detail-box",
                  "data-failed": row.failed ? "true" : undefined,
                  "data-folded": isLongOutput && !model.outputExpanded ? "true" : undefined
                })
                .children(
                  h.div.attrs({ "data-slot": "act-detail-copy" }).children(
                    CopyButton(h, {
                      key: `act-copy-${item.id}`,
                      props: {
                        copyValue: row.output || row.fullTarget,
                        size: "2xs",
                        variant: "ghost",
                        color: "secondary",
                        uniform: true,
                        ariaLabel: "Copy tool output"
                      }
                    })
                  ),
                  h.pre
                    .attrs({ "data-slot": "act-detail-pre" })
                    .children(shownOutput.length > 0 ? shownOutput : "(no output)")
                ),
              isLongOutput
                ? primitiveButton(h)
                  .attrs({
                    type: "button",
                    "data-slot": "act-fold-btn",
                    "aria-expanded": model.outputExpanded ? "true" : "false",
                    "data-testid": `act-output-fold-${item.id}`
                  })
                  .on("click", ActivityToolRowMessage.ToggledOutput())
                  .children(
                    model.outputExpanded
                      ? "Show fewer lines"
                      : `Show all ${outputLines.length} lines`
                  )
                : null
            )
            : null
        )
    }

    return h.div
      .attrs({
        "data-slot": "act-row",
        "data-kind": row.category,
        "data-has-below": h.props.hasBelow ? "true" : "false",
        "data-running": row.running ? "true" : undefined,
        "data-failed": row.failed ? "true" : undefined,
        "data-testid": `act-tool-${item.id}`
      })
      .children(
        glyph,
        h.div.attrs({ "data-slot": "act-tool-body" }).children(
          headerRow,
          hasDetails && model.open ? renderDetail() : null
        )
      )
  }
})

// ---- Consecutive completed tool-call compaction ----

export type ActivityBatchBucket = "read" | "edit" | "search" | "exec" | "web"

export type GroupedActivityEntry =
  | {
    readonly kind: "single"
    readonly item: ActivityItem
  }
  | {
    readonly kind: "batch"
    readonly id: string
    readonly bucket: ActivityBatchBucket
    readonly items: ReadonlyArray<ActivityItem>
  }

const batchBucketFor = (category: ActivityCategory): ActivityBatchBucket | null => {
  switch (category) {
    case "read":
      return "read"
    case "edit":
    case "write":
      return "edit"
    case "search":
    case "glob":
      return "search"
    case "exec":
      return "exec"
    case "web":
      return "web"
    default:
      return null
  }
}

/**
 * Compacts consecutive runs of 2+ completed, non-failed tool calls in the same category
 * into expandable batch entries while keeping thoughts, agent prose, currently running
 * tools, and failed tools individually visible in exact chronological order.
 */
export const groupActivityItems = (
  items: ReadonlyArray<ActivityItem>
): ReadonlyArray<GroupedActivityEntry> => {
  const result: Array<GroupedActivityEntry> = []
  let pendingBucket: ActivityBatchBucket | null = null
  let pendingItems: Array<ActivityItem> = []

  const flushPending = () => {
    if (pendingItems.length === 0) return
    if (pendingItems.length === 1 || pendingBucket === null) {
      for (const it of pendingItems) {
        result.push({ kind: "single", item: it })
      }
    } else {
      result.push({
        kind: "batch",
        id: pendingItems[0]!.id,
        bucket: pendingBucket,
        items: pendingItems
      })
    }
    pendingBucket = null
    pendingItems = []
  }

  for (const item of items) {
    if (item.kind === "thought" || item.kind === "said") {
      flushPending()
      result.push({ kind: "single", item })
      continue
    }
    const row = classifyActivityItem(item)
    const bucket = !row.running && !row.failed ? batchBucketFor(row.category) : null
    if (bucket === null) {
      flushPending()
      result.push({ kind: "single", item })
      continue
    }
    if (pendingBucket === bucket) {
      pendingItems.push(item)
    } else {
      flushPending()
      pendingBucket = bucket
      pendingItems = [item]
    }
  }
  flushPending()
  return result
}

const formatBatchSummary = (
  bucket: ActivityBatchBucket,
  items: ReadonlyArray<ActivityItem>
): {
  readonly icon: IconName
  readonly verb: string
  readonly target: string
  readonly preview: string
  readonly diffAdded: number
  readonly diffRemoved: number
} => {
  const rows = items.map(classifyActivityItem)
  const uniqueTargets: Array<string> = []
  const seenTargets = new Set<string>()
  let diffAdded = 0
  let diffRemoved = 0

  for (const r of rows) {
    diffAdded += r.diffAdded
    diffRemoved += r.diffRemoved
    const t = r.target.trim()
    if (t.length > 0 && !seenTargets.has(t)) {
      seenTargets.add(t)
      uniqueTargets.push(t)
    }
  }

  const count = items.length
  const sameSingleTarget = uniqueTargets.length === 1 ? uniqueTargets[0]! : null

  const icon: IconName =
    bucket === "read"
      ? "file-text"
      : bucket === "edit"
        ? "square-pen"
        : bucket === "search"
          ? "search"
          : bucket === "web"
            ? "globe"
            : "terminal"

  const verb =
    bucket === "read"
      ? "Read"
      : bucket === "edit"
        ? "Edited"
        : bucket === "search"
          ? "Searched"
          : bucket === "web"
            ? "Fetched"
            : "Ran"

  if (sameSingleTarget && (bucket === "read" || bucket === "edit")) {
    return {
      icon,
      verb,
      target: `${sameSingleTarget} ×${count}`,
      preview: "",
      diffAdded,
      diffRemoved
    }
  }

  const target =
    bucket === "read" || bucket === "edit"
      ? `${uniqueTargets.length || count} ${(uniqueTargets.length || count) === 1 ? "file" : "files"}`
      : bucket === "search"
        ? `${count} searches`
        : bucket === "web"
          ? `${count} pages`
          : `${count} commands`

  let preview = ""
  if (bucket === "read" || bucket === "edit") {
    const shown = uniqueTargets.slice(0, 2)
    const rest = uniqueTargets.length - shown.length
    preview = shown.join(", ") + (rest > 0 ? ` +${rest}` : "")
    if (count > uniqueTargets.length && uniqueTargets.length > 0) {
      preview = `${preview} (${count}×)`
    }
  } else if (uniqueTargets.length > 0) {
    const shown = uniqueTargets.slice(0, 2).map((t) => (t.length > 28 ? `${t.slice(0, 27)}…` : t))
    const rest = uniqueTargets.length - shown.length
    preview = shown.join(", ") + (rest > 0 ? ` +${rest}` : "")
  }

  return { icon, verb, target, preview, diffAdded, diffRemoved }
}

// ---- Subagent row component (mirrors Desktop `cp_act_agent`) ----

const ActivitySubagentRowEvents = UiSchema.TaggedEnum({
  Selected: { id: Schema.String },
  Stopped: { id: Schema.String }
})

const ActivitySubagentRowProps = Schema.Struct({
  item: ActivityItem,
  hasBelow: Schema.Boolean,
  openable: Schema.Boolean
})

const ActivitySubagentRowModel = Schema.Struct({
  open: Schema.Boolean
})

const ActivitySubagentRowMessage = UiSchema.TaggedEnum({
  ClickedRow: {},
  ClickedStop: {}
})

const ActivitySubagentRow = Html.component({
  name: "ActivitySubagentRow",
  props: ActivitySubagentRowProps,
  model: ActivitySubagentRowModel,
  message: ActivitySubagentRowMessage,
  events: ActivitySubagentRowEvents
}).make({
  init: () => ({ open: false }),
  update: {
    ClickedRow: ($) => {
      const row = classifyActivityItem($.props.item)
      const subId = row.subagentId ?? ""
      if ($.props.openable && subId.length > 0) {
        return $.emit(ActivitySubagentRowEvents.Selected({ id: subId }))
      }
      return $.evolve({ open: !$.model.open })
    },
    ClickedStop: ($) => {
      const row = classifyActivityItem($.props.item)
      const subId = row.subagentId ?? ""
      if (subId.length > 0) {
        return $.emit(ActivitySubagentRowEvents.Stopped({ id: subId }))
      }
      return $.model
    }
  },
  view: (h, model) => {
    const item = h.props.item
    const row = classifyActivityItem(item)
    const subId = row.subagentId ?? ""
    const canOpenPane = h.props.openable && subId.length > 0
    const hasInlineDetail = !canOpenPane && (row.output.length > 0 || row.failed)

    const glyph = h.span
      .attrs({
        "data-slot": "act-glyph",
        "data-tone": row.failed ? "danger" : row.running ? "primary" : "muted",
        "aria-hidden": "true"
      })
      .children(
        Icon(h, { name: "bot", size: 14 })
      )

    const metaNodes = [
      row.subagentWorktree && row.subagentWorktree.length > 0
        ? h.span
            .attrs({
              "data-slot": "act-subagent-wt",
              title: row.path || row.subagentWorktree
            })
            .children(row.subagentWorktree)
        : null,
      row.subagentToolCount && row.subagentToolCount > 0
        ? h.span
            .attrs({ "data-slot": "act-meta-tag" })
            .children(plural(row.subagentToolCount, "tool", "tools"))
        : null,
      row.statusTag.length > 0
        ? h.span
            .attrs({
              "data-slot": "act-meta-tag",
              "data-tone": row.failed ? "danger" : "muted",
              title: row.subagentAction || row.statusTag
            })
            .children(row.statusTag)
        : null,
      row.timedLabel.length > 0
        ? h.span.attrs({ "data-slot": "act-timed" }).children(row.timedLabel)
        : null,
      canOpenPane
        ? h.span
            .attrs({ "data-slot": "act-subagent-open-icon", "aria-hidden": "true" })
            .children(Icon(h, { name: "chevron-right", size: 12 }))
        : null
    ]

    return h.div
      .attrs({
        "data-slot": "act-row",
        "data-kind": "subagent",
        "data-has-below": h.props.hasBelow ? "true" : "false",
        "data-running": row.running ? "true" : undefined,
        "data-failed": row.failed ? "true" : undefined,
        "data-testid": subId.length > 0 ? `act-subagent-${subId}` : `act-tool-${item.id}`
      })
      .children(
        glyph,
        h.div.attrs({ "data-slot": "act-tool-body" }).children(
          h.div.attrs({ "data-slot": "act-subagent-line" }).children(
            primitiveButton(h)
              .attrs({
                type: "button",
                "data-slot": "act-row-trigger",
                "data-subagent-row": "true",
                "aria-expanded": canOpenPane ? undefined : (model.open ? "true" : "false"),
                "data-testid":
                  subId.length > 0
                    ? `act-subagent-trigger-${subId}`
                    : `act-tool-trigger-${item.id}`
              })
              .on("click", ActivitySubagentRowMessage.ClickedRow())
              .children(
                h.span.attrs({ "data-slot": "act-verb" }).children(row.verb),
                h.span
                  .attrs({
                    "data-slot": "act-target",
                    title: row.fullTarget || row.target
                  })
                  .children(row.target),
                h.span.attrs({ "data-slot": "act-meta" }).children(...metaNodes)
              ),
            canOpenPane && row.running
              ? primitiveButton(h)
                  .attrs({
                    type: "button",
                    "data-slot": "act-subagent-stop",
                    "aria-label": `Stop ${row.target}`,
                    title: "Stop subagent",
                    "data-testid": `act-subagent-stop-${subId}`
                  })
                  .on("click", ActivitySubagentRowMessage.ClickedStop())
                  .children(Icon(h, { name: "square", size: 10 }), h.span("Stop"))
              : null
          ),
          hasInlineDetail && model.open
            ? h.div
                .attrs({
                  "data-slot": "act-detail",
                  "data-testid": `act-tool-detail-${item.id}`
                })
                .children(
                  h.div
                    .attrs({
                      "data-slot": "act-detail-box",
                      "data-failed": row.failed ? "true" : undefined
                    })
                    .children(
                      h.pre
                        .attrs({ "data-slot": "act-detail-pre" })
                        .children(row.output || "(no output)")
                    )
                )
            : null
        )
      )
  }
})

// ---- The activity of a turn, as an execution rail ----

export const ActivityGroupEvents = UiSchema.TaggedEnum({
  SelectedSubagent: { id: Schema.String },
  StopSubagent: { id: Schema.String }
})
export type ActivityGroupEvents = typeof ActivityGroupEvents.Type

export const ActivityGroupProps = Schema.Struct({
  items: Schema.Array(ActivityItem),
  streaming: Schema.Boolean,
  durationMs: Schema.optional(Schema.Number),
  /** Opens every step's details. */
  defaultOpen: Schema.optional(Schema.Boolean),
  openableSubagents: Schema.optional(Schema.Boolean)
})
export type ActivityGroupProps = typeof ActivityGroupProps.Type

const ActivityGroupModel = Schema.Struct({
  /** The steps the person opened or closed, by id. */
  toggled: Schema.Record(Schema.String, Schema.Boolean)
})

const ActivityGroupMessage = UiSchema.TaggedEnum({
  ToggledStep: { id: Schema.String, expanded: Schema.Boolean },
  SubagentSelected: { id: Schema.String },
  SubagentStopped: { id: Schema.String }
})

const isTestCommand = (command: string): boolean =>
  /\b(test|tests|vitest|jest|pytest|check)\b/i.test(command)

const MCP_ACTION_LABELS: Readonly<Record<string, string>> = {
  "openagents.drive.list_files": "List Drive files",
  "openagents.drive.read_file": "Read Drive file",
  "openagents.drive.export_file": "Read Drive doc",
  "openagents.drive.get_file": "Inspect Drive file",
  "openagents.drive.create_or_update_file": "Update Drive file",
  "openagents.drive.update_file": "Update Drive file",
  "openagents.drive.create_folder": "Create Drive folder",
  "openagents.drive.list_mounts": "List Drive mounts",
  "openagents.drive.search_files": "Search Drive files",
  "openagents.projects.list": "List projects",
  "openagents.projects.get": "Read project",
  "openagents.library.add": "Save to library",
  "openagents.library.list": "List library",
  "openagents.library.read": "Read library doc",
  "openagents.library.get": "Read library doc",
  "openagents.docs.create": "Create doc",
  "openagents.docs.update": "Update doc",
  "openagents.docs.read": "Read doc",
  "openagents.docs.list": "List docs",
  "openagents.mail.list_inbox": "Check inbox",
  "openagents.mail.search": "Search email",
  "openagents.mail.read": "Read email",
  "openagents.mail.create_draft": "Draft email",
  "openagents.calendar.list_events": "Check calendar",
  "openagents.connectors.list": "List connectors"
}

const capitalizeFirst = (text: string): string =>
  text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text

/** Converts raw CLI / MCP commands into concise human-readable action phrases. */
export const humanizeToolCommand = (rawCommand: string): string => {
  const cmd = singleLine(rawCommand)
  if (cmd.length === 0) return ""

  // `oa-mcp call openagents.<ns>.<action> '...'`
  const mcpCall = cmd.match(/^oa-mcp\s+call\s+([a-zA-Z0-9_.-]+)/)
  if (mcpCall?.[1]) {
    const toolPath = mcpCall[1]
    const known = MCP_ACTION_LABELS[toolPath]
    if (known) return known
    const parts = toolPath.split(".")
    const action = (parts[parts.length - 1] ?? toolPath).replace(/_/g, " ")
    const ns = parts.length >= 2 ? parts[parts.length - 2]! : ""
    const phrase = ns && ns !== "openagents" && !action.includes(ns)
      ? `${action} (${ns})`
      : action
    return capitalizeFirst(phrase)
  }

  // `oa-mcp search --namespace <ns>`
  const mcpSearchNs = cmd.match(/^oa-mcp\s+search\b.*?--namespace\s+([a-zA-Z0-9_.-]+)/)
  if (mcpSearchNs?.[1]) {
    const ns = mcpSearchNs[1].replace(/^openagents\./, "")
    return `Search ${ns} tools`
  }
  if (/^oa-mcp\s+search\b/.test(cmd)) return "Search tools"

  // `oa-chats read/list ...`
  if (/^oa-chats\s+read\b/.test(cmd)) return "Read chat thread"
  if (/^oa-chats\s+list\b/.test(cmd)) return "List chats"

  return cmd.length > 52 ? `${cmd.slice(0, 51)}…` : cmd
}

/** Extracts a concise single-line summary from an assistant thought block. */
export const summarizeThoughtLine = (rawText: string): string => {
  const text = rawText.trim()
  if (text.length === 0) return ""
  // Prefer bold section heading (`**Checking Google Drive**`)
  const boldHeading = text.match(/\*\*([^*\n]{3,90})\*\*/)
  if (boldHeading?.[1]) {
    return singleLine(boldHeading[1]).replace(/[:.]+$/, "")
  }
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s#>*`-]+/, "").trim())
    .find((line) => line.length > 0)
  if (!firstLine) return ""
  const firstSentence = firstLine.match(/^(.{8,84}?[.!?])(?:\s|$)/)?.[1] ?? firstLine
  const clean = singleLine(firstSentence).replace(/[*`]+/g, "")
  return clean.length > 84 ? `${clean.slice(0, 83)}…` : clean
}

const summarizeSingleItem = (item: ActivityItem): string => {
  if (item.kind === "thought" || item.kind === "said") {
    return summarizeThoughtLine(item.text ?? "")
  }
  const row = classifyActivityItem(item)
  switch (row.category) {
    case "subagent": {
      const snippet = singleLine(item.currentAction || item.description || "")
      return snippet.length > 64 ? `${snippet.slice(0, 63)}…` : snippet
    }
    case "read":
    case "edit":
    case "write": {
      const target = row.target || pathBasename(row.path || row.fullTarget)
      const diffSuffix =
        row.diffAdded > 0 || row.diffRemoved > 0
          ? ` (+${row.diffAdded} −${row.diffRemoved})`
          : ""
      return `${target}${diffSuffix}`.trim()
    }
    case "search":
    case "glob":
    case "web":
      return row.target.length > 56 ? `${row.target.slice(0, 55)}…` : row.target
    default: {
      return humanizeToolCommand(item.command ?? row.target)
    }
  }
}

/** Concise action + count label for an execution rail step (e.g. `Ran 4 commands`, `Read 3 files`, `Thinking`). */
export const activityStepTitle = (entry: GroupedActivityEntry): string => {
  if (entry.kind === "batch") {
    const n = entry.items.length
    const running = entry.items.some((it) => it.running === true)
    switch (entry.bucket) {
      case "read":
        return running ? `Reading ${n} files` : `Read ${n} files`
      case "edit":
        return running ? `Editing ${n} files` : `Edited ${n} files`
      case "search":
        return running ? `Running ${n} searches` : `Ran ${n} searches`
      case "web":
        return running ? `Fetching ${n} pages` : `Fetched ${n} pages`
      case "exec":
      default:
        return running ? `Running ${n} commands` : `Ran ${n} commands`
    }
  }
  const item = entry.item
  if (item.kind === "thought") return item.running === true ? "Thinking" : "Thought"
  if (item.kind === "said") return "Note"
  const row = classifyActivityItem(item)
  switch (row.category) {
    case "subagent":
      return railTitleWords(singleLine(item.description || item.agent || ""), "Subagent")
    case "read":
      return row.running ? "Reading file" : "Read file"
    case "edit":
      return row.running ? "Editing file" : "Edited file"
    case "write":
      return row.running ? "Writing file" : "Wrote file"
    case "search":
      return row.running ? "Searching code" : "Searched code"
    case "glob":
      return row.running ? "Finding files" : "Found files"
    case "web":
      return row.running ? "Fetching page" : "Fetched page"
    default:
      if (isTestCommand(item.command ?? "")) {
        return row.running ? "Running tests" : "Ran tests"
      }
      return row.running ? "Running command" : "Ran command"
  }
}

/** Single-line description of what a rail step is actually doing, shown inline beside the title. */
export const activityStepSummary = (entry: GroupedActivityEntry): string => {
  if (entry.kind === "single") {
    return summarizeSingleItem(entry.item)
  }
  if (entry.bucket === "read" || entry.bucket === "edit") {
    const summary = formatBatchSummary(entry.bucket, entry.items)
    return summary.preview.length > 0 ? summary.preview : summary.target
  }
  const uniqueActions: Array<string> = []
  const seen = new Set<string>()
  for (const item of entry.items) {
    const label =
      entry.bucket === "exec"
        ? humanizeToolCommand(item.command ?? "")
        : classifyActivityItem(item).target.trim()
    if (label.length > 0 && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase())
      uniqueActions.push(label)
    }
  }
  if (uniqueActions.length === 0) return ""
  const shown = uniqueActions.slice(0, 2)
  const rest = uniqueActions.length - shown.length
  return shown.join(", ") + (rest > 0 ? `, +${rest} more` : "")
}

/** The ring state of a step. Waiting on the person comes before running. */
export const activityStepState = (entry: GroupedActivityEntry): RailStepState => {
  if (entry.kind === "batch") {
    if (entry.items.some((it) => it.running === true)) return "running"
    return "done"
  }
  const item = entry.item
  if (item.waitingPermission === true) return "waiting"
  if (item.kind === "thought" || item.kind === "said") return item.running === true ? "running" : "done"
  const row = classifyActivityItem(item)
  return row.failed ? "failed" : row.running ? "running" : "done"
}

/**
 * The steps a turn took, drawn as an `ExecutionRail`: a ring, concise action/count
 * label, and one-line summary of what is actually being done. Clicking any step
 * expands in place to show its commands, outputs, diffs, or full thought text.
 */
export const ActivityGroup = Html.component({
  name: "ActivityGroup",
  props: ActivityGroupProps,
  model: ActivityGroupModel,
  message: ActivityGroupMessage,
  events: ActivityGroupEvents
}).make({
  init: () => ({ toggled: {} }),
  update: {
    ToggledStep: ($, { id, expanded }) =>
      $.evolve({ toggled: { ...$.model.toggled, [id]: expanded } }),
    SubagentSelected: ($, { id }) => $.emit(ActivityGroupEvents.SelectedSubagent({ id })),
    SubagentStopped: ($, { id }) => $.emit(ActivityGroupEvents.StopSubagent({ id }))
  },
  view: (h, model) => {
    const props = h.props
    if (props.items.length === 0) return h.div.class("hidden")

    const hasRunningSubagent = props.items.some((it) => {
      if (it.kind !== "subagent") return false
      return it.running === true || (it.status ?? "").toLowerCase() === "running"
    })
    const live = props.streaming || hasRunningSubagent
    const workedSeconds =
      !live && props.durationMs !== undefined && props.durationMs >= 0
        ? Math.round(props.durationMs / 1000)
        : null
    const openableSubagents = props.openableSubagents === true

    const details = (entry: GroupedActivityEntry) => {
      if (entry.kind === "batch") {
        // Expand directly into the batch's individual tool rows (no redundant double-nested header)
        return h.div
          .attrs({
            "data-slot": "act-batch-children",
            "data-testid": `act-batch-children-${entry.id}`
          })
          .children(
            ...entry.items.map((child, idx) =>
              ActivityToolRow(h, {
                key: `act-tl-${child.id}`,
                props: {
                  item: child,
                  hasBelow: idx + 1 < entry.items.length
                }
              })
            )
          )
      }
      const item = entry.item
      if (item.kind === "thought" || item.kind === "said") {
        return ActivityThoughtRow(h, {
          key: `act-th-${item.id}`,
          props: {
            id: item.id,
            text: item.text ?? "",
            said: item.kind === "said",
            running: item.running === true,
            hasBelow: false
          }
        })
      }
      if (classifyActivityItem(item).category === "subagent") {
        return ActivitySubagentRow(h, {
          key: `act-sub-${item.subagentId || item.id}`,
          props: { item, hasBelow: false, openable: openableSubagents },
          onEmit: {
            Selected: ({ id }) => ActivityGroupMessage.SubagentSelected({ id }),
            Stopped: ({ id }) => ActivityGroupMessage.SubagentStopped({ id })
          }
        })
      }
      return ActivityToolRow(h, {
        key: `act-tl-${item.id}`,
        props: { item, hasBelow: false, defaultOpen: true }
      })
    }

    const steps = groupActivityItems(props.items).map((entry) => {
      const id = entry.kind === "batch" ? entry.id : entry.item.id
      const agent = entry.kind === "single" && classifyActivityItem(entry.item).category === "subagent"
      const title = activityStepTitle(entry)
      const rawSummary = activityStepSummary(entry)
      const summary =
        rawSummary.length > 0 && rawSummary.toLowerCase() !== title.toLowerCase()
          ? rawSummary
          : ""
      return {
        id,
        title,
        ...(summary.length > 0 ? { summary } : {}),
        state: activityStepState(entry),
        agent,
        details: details(entry),
        expanded: model.toggled[id] ?? props.defaultOpen === true
      }
    })

    return h.div
      .attrs({
        "data-slot": "act-group",
        "data-live": live ? "true" : undefined,
        "data-testid": "ai-activity-group"
      })
      .children(
        ExecutionRail(h, {
          label: formatActivitySummary(props.items, { live, workedSeconds }),
          items: steps,
          onToggle: (id, expanded) => ActivityGroupMessage.ToggledStep({ id, expanded }),
          testId: "act-rail"
        })
      )
  }
})
