/**
 * Agent/subagent inline tree, Skill, Cron, Worktree, silent-at-rest, and
 * generic fallback renderers.
 */
import { StyledText, bold, dim, fg } from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_VERBOSE_OUTPUT_LINES,
  appendFeedbackLine,
  buildFileLinkUrl,
  buildPendingStateLines,
  finalizePlan,
  formatCompactDuration,
  formatCompactTokens,
  formatTruncationHint,
  getFriendlyToolName,
  makeLine,
  normalizeToolName,
  parseToolArgsObject,
  readNumberArg,
  readRawToolOutput,
  readStringArg,
  resolveEffectiveVisualState,
  splitNonTrailingLines,
  truncateText,
  tryParseJsonObject,
  type ToolBadgeTone,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRenderTone,
  type ToolStatusBadge
} from "./renderShared.ts"

interface DerivedAgentMeta {
  readonly toolUses: number
  readonly tokens?: number | undefined
  readonly durationMs?: number | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly prompt?: string | undefined
  readonly response?: string | undefined
  readonly liveActivity?: string | undefined
}

function parseIntegerTokenCount(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const digits = raw.replaceAll(",", "").trim()
  if (!/^\d+$/.test(digits)) return undefined
  const parsed = Number.parseInt(digits, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function deriveAgentMetaFromInput(
  input: ToolRenderInput,
  args: Readonly<Record<string, unknown>>,
  agentType: string
): DerivedAgentMeta {
  const tree = input.agentTree
  let toolUses = tree?.toolUses
  let tokens = tree?.tokens
  let durationMs = input.durationMs ?? input.elapsedMs
  let model = tree?.model
  let effort = tree?.effort
  const prompt = tree?.prompt ?? readStringArg(args, ["prompt"])
  let response = tree?.response

  const rawOutput = readRawToolOutput(input)
  if (rawOutput) {
    const tagMatch = /<subagent_result\b([^>]*)>([\s\S]*?)<\/subagent_result>/i.exec(rawOutput)
    if (tagMatch) {
      const attrs = tagMatch[1] ?? ""
      const readAttr = (attrName: string): string | undefined => {
        const m = new RegExp(`\\b${attrName}="([^"]*)"`, "i").exec(attrs)
        return m?.[1]?.trim() || undefined
      }
      if (toolUses === undefined) {
        toolUses = parseIntegerTokenCount(readAttr("tools"))
      }
      if (tokens === undefined) {
        tokens = parseIntegerTokenCount(readAttr("tokens"))
      }
      if (durationMs === undefined) {
        durationMs = parseIntegerTokenCount(readAttr("duration_ms"))
      }
      if (!model) {
        model = readAttr("model")
      }
      if (!effort) {
        effort = readAttr("reasoning_effort")
      }
      if (!response) {
        const inner = (tagMatch[2] ?? "").trim()
        if (inner.length > 0) response = inner
      }
    }
  }

  if (input.preview) {
    if (toolUses === undefined) {
      const m = /\b(\d+)\s+tools?\b/i.exec(input.preview)
      toolUses = parseIntegerTokenCount(m?.[1])
    }
    if (tokens === undefined) {
      const m = /\b([\d,]+)\s+tok(?:ens?)?\b/i.exec(input.preview)
      tokens = parseIntegerTokenCount(m?.[1])
    }
  }

  let liveActivity: string | undefined
  const progress = input.progressDetail?.trim()
  if (progress && progress.length > 0) {
    if (toolUses === undefined) {
      const m = /\b(\d+)\s+tools?\b/i.exec(progress)
      toolUses = parseIntegerTokenCount(m?.[1])
    }
    if (input.state === "running") {
      const stripped = progress
        .replace(/^\d+\s+tools?\s*·\s*/i, "")
        .replace(new RegExp(`^${agentType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*·\\s*`, "i"), "")
        .trim()
      if (stripped.length > 0) {
        liveActivity = truncateText(stripped, 64)
      }
    }
  }

  return {
    toolUses: toolUses ?? 0,
    ...(tokens !== undefined ? { tokens } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(prompt ? { prompt } : {}),
    ...(response ? { response } : {}),
    ...(liveActivity ? { liveActivity } : {})
  }
}

/** Inline `Agent` / Subagent `├─`/`└─` tree renderer (`S3-26`). */
export function renderAgentTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const tree = input.agentTree
  const agentType =
    tree?.agentType ??
    readStringArg(args, ["subagent_type", "agentType", "type", "role"]) ??
    "agent"
  const derived = deriveAgentMetaFromInput(input, args, agentType)
  const description =
    tree?.label ??
    readStringArg(args, ["description", "name", "task"]) ??
    input.summary ??
    agentType
  const argSummary = truncateText(description, 80)

  const badgeTone: ToolBadgeTone =
    input.state === "error" || input.outcome === "error"
      ? "error"
      : input.state === "warning" || input.outcome === "interrupted"
        ? "warning"
        : "info"
  const typeBadge: ToolStatusBadge = {
    label: derived.model ? `${agentType} · ${derived.model}` : agentType,
    tone: badgeTone
  }

  const lines: Array<ToolRenderLine> = []
  const metaParts: Array<string> = []
  const uses = derived.toolUses
  metaParts.push(`${uses} ${uses === 1 ? "tool use" : "tool uses"}`)
  if (derived.tokens !== undefined) {
    metaParts.push(`${formatCompactTokens(derived.tokens)} tokens`)
  }
  const dur = derived.durationMs
  if (dur !== undefined) {
    metaParts.push(formatCompactDuration(dur))
  }
  if (derived.effort) {
    metaParts.push(`effort:${derived.effort}`)
  }
  if (derived.liveActivity) {
    metaParts.push(derived.liveActivity)
  }

  const recent = (tree?.recentTools ?? []).slice(-3)
  const hasVerbosePromptOrResponse =
    ctx.verbose &&
    ((derived.prompt && derived.prompt.trim().length > 0) ||
      (derived.response && derived.response.trim().length > 0))

  const hasSubItems = recent.length > 0 || hasVerbosePromptOrResponse
  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      metaParts.join(" · "),
      input.state === "running" ? "accent" : "secondary",
      {
        styled: new StyledText([
          bold(fg(ctx.theme.text.primary)(`${uses} ${uses === 1 ? "tool use" : "tool uses"}`)),
          ...(derived.tokens !== undefined
            ? [fg(ctx.theme.text.muted)(` · ${formatCompactTokens(derived.tokens)} tokens`)]
            : []),
          ...(dur !== undefined
            ? [fg(ctx.theme.text.muted)(` · ${formatCompactDuration(dur)}`)]
            : []),
          ...(derived.effort ? [dim(fg(ctx.theme.text.subtle)(` · ${derived.effort}`))] : []),
          ...(derived.liveActivity ? [fg(ctx.theme.text.accent)(` · ${derived.liveActivity}`)] : [])
        ])
      }
    )
  )

  recent.forEach((child, idx) => {
    const isLast = idx === recent.length - 1 && !hasVerbosePromptOrResponse
    const branch = isLast ? "  └─ " : "  ├─ "
    const friendly = getFriendlyToolName(child.name)
    const childArg = child.summary ? `(${truncateText(child.summary, 60)})` : ""
    const childTiming =
      child.durationMs !== undefined ? ` · ${formatCompactDuration(child.durationMs)}` : ""
    const tone: ToolRenderTone =
      child.state === "error"
        ? "error"
        : child.state === "warning"
          ? "warning"
          : child.state === "running"
            ? "accent"
            : "muted"
    lines.push(makeLine(branch, `${friendly}${childArg}${childTiming}`, tone))
  })

  if (ctx.verbose && derived.prompt && derived.prompt.trim().length > 0) {
    const promptLines = splitNonTrailingLines(derived.prompt).slice(0, 40)
    promptLines.forEach((pLine, idx) => {
      const branch = idx === promptLines.length - 1 && !derived.response ? "  └─ " : "  ├─ "
      lines.push(makeLine(branch, idx === 0 ? `Prompt: ${pLine}` : pLine, "muted"))
    })
  }

  let truncated = 0
  if (ctx.verbose && derived.response && derived.response.trim().length > 0) {
    const respLines = splitNonTrailingLines(derived.response)
    const shown = respLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    shown.forEach((rLine, idx) => {
      const branch = idx === shown.length - 1 ? "  └─ " : "  ├─ "
      lines.push(makeLine(branch, rLine, "secondary"))
    })
    truncated = Math.max(0, respLines.length - shown.length)
  } else if (!ctx.verbose && (derived.response || derived.prompt) && !hasSubItems && input.state !== "running") {
    lines.push(
      makeLine("  └─ ", "(ctrl+o to expand prompt & response)", "muted", {
        isTruncationHint: true
      })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "Agent",
    argSummary,
    badge: typeBadge,
    lines,
    truncatedLineCount: truncated
  })
}

/** `Skill` (`skill`) compact card renderer (`S3-33`). */
export function renderSkillTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const displayName = "Skill"
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const xmlNameMatch = rawOut ? /<skill\b[^>]*\bname="([^"]+)"/.exec(rawOut) : null
  const xmlPathMatch = rawOut ? /<skill\b[^>]*\bpath="([^"]+)"/.exec(rawOut) : null
  const rawSkillName =
    readStringArg(args, ["name", "skill", "skill_name", "skillName"]) ??
    (parsed ? readStringArg(parsed, ["name", "skill"]) : undefined) ??
    xmlNameMatch?.[1] ??
    input.summary ??
    ""
  const cleanName = rawSkillName.trim().replace(/^\/+/, "")
  const skillArgs = readStringArg(args, ["args", "prompt"])
  const skillPath =
    xmlPathMatch?.[1] ?? (parsed ? readStringArg(parsed, ["path", "skillPath"]) : undefined)
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(skillPath, ctx.cwd) : undefined

  const argSummary = cleanName
    ? `/${cleanName}${skillArgs ? ` ${truncateText(skillArgs, 48)}` : ""}`
    : ""

  const pending = buildPendingStateLines(
    input,
    cleanName ? `Loading /${cleanName}…` : "Loading skill…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      "Skill failed"
    ).trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")]
    })
  }

  const unwrappedBody = rawOut
    ? rawOut.replace(/^<skill\b[^>]*>\n?/, "").replace(/\n?<\/skill>\s*$/, "")
    : undefined
  const bodyLines = splitNonTrailingLines(unwrappedBody)
  const previewLinesMatch = /^(\d+)\s+lines?$/i.exec((input.preview ?? "").trim())
  const lineCount = previewLinesMatch
    ? Number.parseInt(previewLinesMatch[1]!, 10)
    : bodyLines.length

  const summaryText = cleanName
    ? `Loaded skill /${cleanName}${lineCount > 0 ? ` (${lineCount} ${lineCount === 1 ? "line" : "lines"})` : ""}${timing}`
    : `Loaded skill${lineCount > 0 ? ` (${lineCount} ${lineCount === 1 ? "line" : "lines"})` : ""}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", { linkUrl: headerLinkUrl })
  ]
  let truncated = 0
  if (ctx.verbose && bodyLines.length > 0 && parsed === undefined) {
    const shown = bodyLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    for (const l of shown) {
      lines.push(makeLine("     ", l, "muted"))
    }
    truncated = Math.max(0, bodyLines.length - shown.length)
  }
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `CronCreate` / `CronList` / `CronDelete` compact card renderer (`S3-34`). */
export function renderCronTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isCreate = lower === "cron_create" || lower === "croncreate"
  const isDelete = lower === "cron_delete" || lower === "crondelete"
  const displayName = isCreate ? "CronCreate" : isDelete ? "CronDelete" : "CronList"

  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""

  const pending = buildPendingStateLines(
    input,
    isCreate ? "Scheduling task…" : isDelete ? "Deleting scheduled task…" : "Listing schedules…"
  )
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: pending
    })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      `${displayName} failed`
    ).trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")]
    })
  }

  if (isCreate) {
    const taskObj =
      parsed && parsed["task"] && typeof parsed["task"] === "object" && !Array.isArray(parsed["task"])
        ? (parsed["task"] as Record<string, unknown>)
        : parsed
    const expr =
      (taskObj ? readStringArg(taskObj, ["expression", "cron", "schedule"]) : undefined) ??
      readStringArg(args, ["expression", "cron", "schedule"]) ??
      ""
    const scope =
      (taskObj ? readStringArg(taskObj, ["scope"]) : undefined) ??
      readStringArg(args, ["scope"]) ??
      "session"
    const taskId = taskObj ? readStringArg(taskObj, ["id"]) : undefined
    const label =
      (taskObj ? readStringArg(taskObj, ["label"]) : undefined) ??
      readStringArg(args, ["label"])
    const promptText =
      (taskObj ? readStringArg(taskObj, ["prompt"]) : undefined) ??
      readStringArg(args, ["prompt"])
    const nextFire = parsed ? readStringArg(parsed, ["nextFireAtIso", "nextFireAt"]) : undefined

    const argSummary = expr ? `${expr} · ${scope}` : input.summary ?? ""
    const detailParts: Array<string> = [
      `Scheduled${taskId ? ` ${taskId}` : ""}${expr ? ` (${expr})` : ""}`
    ]
    if (label) {
      detailParts.push(label)
    } else if (promptText) {
      detailParts.push(`"${truncateText(promptText, 48)}"`)
    }
    if (nextFire) {
      detailParts.push(`next ${nextFire}`)
    }
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      badge: {
        label: scope === "durable" ? "Durable schedule" : "Session schedule",
        tone: "info"
      },
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `${detailParts.join(" · ")}${timing}`,
          "secondary"
        )
      ]
    })
  }

  if (isDelete) {
    const deletedObj =
      parsed &&
      parsed["deleted"] &&
      typeof parsed["deleted"] === "object" &&
      !Array.isArray(parsed["deleted"])
        ? (parsed["deleted"] as Record<string, unknown>)
        : parsed
    const id =
      (deletedObj ? readStringArg(deletedObj, ["id"]) : undefined) ??
      readStringArg(args, ["id", "task_id", "taskId"]) ??
      input.summary ??
      ""
    const expr = deletedObj ? readStringArg(deletedObj, ["expression"]) : undefined
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: id,
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `Deleted scheduled task${id ? ` ${id}` : ""}${expr ? ` (${expr})` : ""}${timing}`,
          "secondary"
        )
      ]
    })
  }

  // `cron_list`
  const scopeFilter = readStringArg(args, ["scope"])
  const tasksArr = parsed && Array.isArray(parsed["tasks"]) ? parsed["tasks"] : []
  const count = (parsed ? readNumberArg(parsed, ["count"]) : undefined) ?? tasksArr.length
  const missedCount =
    parsed && Array.isArray(parsed["missedTasks"]) ? parsed["missedTasks"].length : 0
  const missedSuffix = missedCount > 0 ? ` · ${missedCount} missed` : ""
  const headerText =
    count === 0
      ? `No scheduled tasks${missedSuffix}${timing}`
      : `${count} scheduled ${count === 1 ? "task" : "tasks"}${missedSuffix}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, headerText, "secondary")
  ]
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = tasksArr.slice(0, cap)
  for (const item of shown) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const id = readStringArg(rec, ["id"]) ?? "task"
      const expr = readStringArg(rec, ["expression"]) ?? ""
      const itemScope = readStringArg(rec, ["scope"]) ?? "session"
      const itemPrompt = readStringArg(rec, ["label", "prompt"])
      const rowText = `${id}${expr ? ` · ${expr}` : ""} [${itemScope}]${itemPrompt ? ` — ${truncateText(itemPrompt, 48)}` : ""}`
      lines.push(makeLine("     ", rowText, "muted"))
    }
  }
  const hidden = Math.max(0, tasksArr.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  return finalizePlan(input, ctx, {
    displayName,
    argSummary: scopeFilter ?? "",
    lines,
    truncatedLineCount: hidden
  })
}

/** `EnterWorktree` / `ExitWorktree` compact card renderer (`S3-35`). */
export function renderWorktreeTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isEnter = lower === "enter_worktree" || lower === "enterworktree"
  const displayName = isEnter ? "EnterWorktree" : "ExitWorktree"

  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""

  const pending = buildPendingStateLines(
    input,
    isEnter ? "Creating worktree…" : "Exiting worktree…"
  )
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: pending
    })
  }

  const refusedDirty = parsed && parsed["refusedDirty"] === true
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (refusedDirty || effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      `${displayName} failed`
    ).trim()
    const tone: ToolRenderTone = refusedDirty ? "warning" : "error"
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      badge: refusedDirty
        ? { label: "Dirty worktree", tone: "warning" }
        : { label: "Error", tone: "error" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, tone)]
    })
  }

  if (isEnter) {
    const wtPath =
      (parsed ? readStringArg(parsed, ["worktreePath", "cwd", "path"]) : undefined) ??
      readStringArg(args, ["worktreePath", "path"])
    const branch =
      (parsed ? readStringArg(parsed, ["branch", "branchName"]) : undefined) ??
      readStringArg(args, ["branch"])
    const name =
      (parsed ? readStringArg(parsed, ["name"]) : undefined) ?? readStringArg(args, ["name"])
    const headerLinkUrl =
      ctx.enableLinks !== false ? buildFileLinkUrl(wtPath, ctx.cwd) : undefined
    const argSummary = name ?? branch ?? wtPath ?? input.summary ?? ""
    const branchNote = branch ? `branch ${branch}` : "detached"
    const targetLabel = wtPath ?? name ?? "worktree"
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: branch ? `branch:${branch}` : "detached", tone: "info" },
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `Entered worktree ${targetLabel} (${branchNote})${timing}`,
          "info",
          { linkUrl: headerLinkUrl }
        )
      ]
    })
  }

  // `exit_worktree`
  const action =
    (parsed ? readStringArg(parsed, ["action"]) : undefined) ??
    readStringArg(args, ["action"]) ??
    "remove"
  const wtPath = parsed ? readStringArg(parsed, ["worktreePath", "path"]) : undefined
  const restoredCwd = parsed ? readStringArg(parsed, ["restoredCwd", "cwd"]) : undefined
  const branch = parsed ? readStringArg(parsed, ["branch", "branchName"]) : undefined
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(restoredCwd ?? wtPath, ctx.cwd) : undefined
  const verb = action === "keep" ? "Exited and kept worktree" : "Removed worktree"
  const summaryText = `${verb}${wtPath ? ` ${wtPath}` : ""}${branch ? ` (${branch})` : ""}${restoredCwd ? ` → ${restoredCwd}` : ""}${timing}`

  return finalizePlan(input, ctx, {
    displayName,
    argSummary: action,
    headerLinkUrl,
    badge: {
      label: action === "keep" ? "Worktree kept" : "Worktree removed",
      tone: "success"
    },
    lines: [
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        linkUrl: headerLinkUrl
      })
    ]
  })
}

/** Silent-at-rest tools (`todowrite`, `todoread`, `get_dynamic_tools`, `tool_search`) (`S3-28`, `S3-36`). */
export function renderSilentAtRestTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const displayName = getFriendlyToolName(input.name)
  const argSummary = input.summary ?? ""
  if (!ctx.verbose) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      silent: true,
      lines: []
    })
  }

  const body = splitNonTrailingLines(input.fullOutput ?? input.preview)
  const shown = body.slice(0, MAX_VERBOSE_OUTPUT_LINES)
  const lines: Array<ToolRenderLine> =
    shown.length > 0
      ? shown.map((line, idx) =>
          makeLine(idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ", line, "muted")
        )
      : [makeLine(PSIONIC_GLYPHS.resultConnector, input.preview ?? "Done", "muted")]

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    silent: false,
    lines,
    truncatedLineCount: Math.max(0, body.length - shown.length)
  })
}

/** Generic fallback renderer for any unregistered tool. */
export function renderGenericTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const displayName = getFriendlyToolName(input.name)
  const argSummary = truncateText(input.summary ?? "", 90)
  const pending = buildPendingStateLines(input, `Running ${displayName}…`)
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  const rawBody =
    effectiveState === "error"
      ? input.stderr ?? input.fullOutput ?? input.preview
      : input.fullOutput ?? input.preview
  const bodyLines = splitNonTrailingLines(rawBody)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = bodyLines.slice(0, cap)
  const tone: ToolRenderTone =
    effectiveState === "error"
      ? "error"
      : effectiveState === "warning"
        ? "warning"
        : effectiveState === "hook-blocked"
          ? "muted"
          : "secondary"

  const lines: Array<ToolRenderLine> = shown.map((line, idx) =>
    makeLine(idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ", line, tone)
  )
  const hidden = Math.max(0, bodyLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  if (lines.length === 0) {
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `Done${timing}`, tone))
  }
  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: hidden
  })
}
