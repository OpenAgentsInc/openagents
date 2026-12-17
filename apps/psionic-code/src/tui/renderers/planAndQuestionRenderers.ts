/**
 * Plan mode (`EnterPlanMode`, `ExitPlanMode`, `Plan`) and interactive
 * `AskUserQuestion` renderers.
 */
import { StyledText, bold, fg } from "@opentui/core"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_VERBOSE_OUTPUT_LINES,
  appendFeedbackLine,
  buildFileLinkUrl,
  buildPendingStateLines,
  finalizePlan,
  formatTruncationHint,
  makeLine,
  normalizeToolName,
  parseToolArgsObject,
  readRawToolOutput,
  readStringArg,
  resolveEffectiveVisualState,
  splitNonTrailingLines,
  tryParseJsonObject,
  type AskUserQuestionAnswerItem,
  type AskUserQuestionRenderInfo,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRendererFn,
  type ToolStatusBadge
} from "./renderShared.ts"

/** `Plan` (`enter_plan_mode`, `exit_plan_mode`, `plan`) renderer (`S3-29`). */
export function renderPlanTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const info = input.planInfo
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const parsedPlanPath = parsed
    ? readStringArg(parsed, ["planFilePath", "planPath", "plan_path", "path"])
    : undefined
  const parsedTitle = parsed ? readStringArg(parsed, ["title"]) : undefined
  const parsedStatus = parsed ? readStringArg(parsed, ["status"]) : undefined
  const parsedNextMode = parsed
    ? readStringArg(parsed, ["nextPermissionMode", "next_permission_mode", "permissionMode"])
    : undefined
  const parsedPlanMd = parsed
    ? readStringArg(parsed, ["plan", "planMarkdown", "plan_markdown", "planContent"])
    : undefined
  const parsedFeedback = parsed ? readStringArg(parsed, ["feedback"]) : undefined
  const parsedMessage = parsed ? readStringArg(parsed, ["message", "error"]) : undefined
  const parsedApproved =
    parsed && typeof parsed["approved"] === "boolean"
      ? parsed["approved"]
      : parsedStatus === "approved"
        ? true
        : parsedStatus === "rejected" || parsedStatus === "revised" || parsedStatus === "cancelled"
          ? false
          : undefined

  const planPath =
    info?.planPath ??
    parsedPlanPath ??
    readStringArg(args, ["planFilePath", "planPath", "plan_path", "path"])
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(planPath, ctx.cwd) : undefined

  const isEnter = info?.action === "enter" || lower === "enter_plan_mode"
  const displayName = isEnter
    ? "EnterPlanMode"
    : lower === "exit_plan_mode" || info?.action === "exit"
      ? "ExitPlanMode"
      : "Plan"
  const title = info?.title ?? parsedTitle ?? readStringArg(args, ["title"])
  const argSummary = title ?? planPath ?? input.summary ?? ""

  if (isEnter) {
    const pendingEnter = buildPendingStateLines(input, "Entering plan mode…")
    if (pendingEnter) {
      return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pendingEnter })
    }
    const effectiveEnterState = resolveEffectiveVisualState(input.state, input.outcome)
    if (
      effectiveEnterState === "error" ||
      effectiveEnterState === "warning" ||
      (parsed && parsed["ok"] === false)
    ) {
      const errText =
        parsedMessage ??
        (parsed === undefined ? rawOut?.trim() : undefined) ??
        input.stderr?.trim() ??
        input.preview?.trim() ??
        "Plan mode declined"
      return finalizePlan(input, ctx, {
        displayName,
        argSummary,
        headerLinkUrl,
        badge: {
          label: effectiveEnterState === "error" ? "Error" : "Declined",
          tone: effectiveEnterState === "error" ? "error" : "warning"
        },
        lines: [
          makeLine(
            PSIONIC_GLYPHS.resultConnector,
            errText,
            effectiveEnterState === "error" ? "error" : "warning"
          )
        ]
      })
    }
    const statusSuffix =
      parsedStatus && parsedStatus !== "drafting" ? ` (${parsedStatus})` : ""
    const text = planPath
      ? `Entered plan mode${statusSuffix} · ${planPath}`
      : `Entered plan mode${statusSuffix}`
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: "Plan mode", tone: "info" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, text, "info", { linkUrl: headerLinkUrl })]
    })
  }

  const pending = buildPendingStateLines(input, "Reviewing plan…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" && info === undefined && parsed === undefined) {
    const errText = (input.stderr ?? rawOut ?? input.preview ?? "Exit plan mode failed").trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: "Error", tone: "error" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, errText, "error")]
    })
  }

  const lines: Array<ToolRenderLine> = []
  const approved =
    info?.approved ??
    parsedApproved ??
    (input.outcome !== "rejected" &&
      input.state !== "error" &&
      !(parsed && parsed["ok"] === false))
  const isCancelled =
    parsedStatus === "cancelled" || (parsed && parsed["option"] === "cancel")
  const badge: ToolStatusBadge = approved
    ? { label: info?.decisionLabel ?? "Plan approved", tone: "success" }
    : {
        label: info?.decisionLabel ?? (isCancelled ? "Plan cancelled" : "Plan revised"),
        tone: "warning"
      }

  const headerParts: Array<string> = []
  if (planPath) {
    headerParts.push(`${approved ? "Approved plan" : "Plan not approved"} · ${planPath}`)
  } else {
    headerParts.push(
      approved ? "Plan approved" : isCancelled ? "Plan review cancelled" : "Plan revision requested"
    )
  }
  if (approved && parsedNextMode) {
    headerParts.push(`mode: ${parsedNextMode}`)
  }
  if (approved && parsed && parsed["clearContext"] === true) {
    headerParts.push("context cleared")
  }
  if (!approved && parsedStatus && parsedStatus !== "rejected" && parsedStatus !== "revised") {
    headerParts.push(parsedStatus)
  }
  const headerLine = headerParts.join(" · ")

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      headerLine,
      approved ? "success" : "warning",
      { linkUrl: headerLinkUrl }
    )
  )

  const inlineArgPlan = readStringArg(args, ["plan"])
  const planMd =
    info?.planMarkdown ??
    parsedPlanMd ??
    (parsed !== undefined ? inlineArgPlan : (rawOut ?? inlineArgPlan))
  const mdLines = splitNonTrailingLines(planMd)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = mdLines.slice(0, cap)
  shown.forEach((l) => lines.push(makeLine("     ", l, "secondary")))
  const hidden = Math.max(0, mdLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  appendFeedbackLine(lines, input.feedback ?? parsedFeedback)

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    badge,
    lines,
    truncatedLineCount: hidden
  })
}

export const renderPlanModeTool: ToolRendererFn = renderPlanTool

function formatQuestionAnswerValue(val: unknown): string | undefined {
  if (typeof val === "string") {
    const trimmed = val.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val)
  }
  if (Array.isArray(val)) {
    const parts = val
      .map((item) =>
        typeof item === "string"
          ? item.trim()
          : typeof item === "number" || typeof item === "boolean"
            ? String(item)
            : ""
      )
      .filter((s) => s.length > 0)
    return parts.length > 0 ? parts.join(", ") : undefined
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>
    return (
      formatQuestionAnswerValue(obj["value"]) ??
      formatQuestionAnswerValue(obj["answer"]) ??
      formatQuestionAnswerValue(obj["selectedLabels"]) ??
      formatQuestionAnswerValue(obj["selected"])
    )
  }
  return undefined
}

const RESERVED_QUESTION_PAYLOAD_KEYS = new Set([
  "ok",
  "status",
  "summary",
  "questions",
  "details",
  "answers",
  "declined",
  "declineReason",
  "decline_reason",
  "note",
  "error"
])

function extractParsedQuestionInfo(
  input: ToolRenderInput,
  args: Readonly<Record<string, unknown>>
): AskUserQuestionRenderInfo | undefined {
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  if (!parsed) return undefined

  const status = typeof parsed["status"] === "string" ? parsed["status"] : undefined
  if (
    parsed["declined"] === true ||
    status === "cancelled" ||
    status === "declined" ||
    status === "chat"
  ) {
    const reason =
      readStringArg(parsed, ["declineReason", "decline_reason", "note", "error"]) ??
      (status === "chat" ? "User chose to chat about this" : "User declined questions")
    return { declined: true, declineReason: reason }
  }

  interface QuestionSpec {
    readonly question: string
    readonly header?: string | undefined
    readonly id?: string | undefined
  }
  const rawQuestionsSource = Array.isArray(parsed["questions"])
    ? parsed["questions"]
    : Array.isArray(args["questions"])
      ? args["questions"]
      : []
  const questionSpecs: Array<QuestionSpec> = []
  for (const item of rawQuestionsSource) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const q = readStringArg(rec, ["question", "prompt", "header", "id"])
      if (q) {
        questionSpecs.push({
          question: q,
          header: readStringArg(rec, ["header"]),
          id: readStringArg(rec, ["id"])
        })
      }
    }
  }

  const resolvedAnswers: Array<AskUserQuestionAnswerItem> = []

  // 1. Structured `details: [{ question, header, value, selectedLabels }]`
  if (Array.isArray(parsed["details"])) {
    for (const detail of parsed["details"]) {
      if (detail && typeof detail === "object" && !Array.isArray(detail)) {
        const d = detail as Record<string, unknown>
        const q = readStringArg(d, ["question", "header"])
        const a = formatQuestionAnswerValue(d["value"] ?? d["selectedLabels"] ?? d["answer"])
        if (q && a) {
          resolvedAnswers.push({ question: q, answer: a })
        }
      }
    }
  }

  // 2. Array `answers: [{ question, answer }]`
  if (resolvedAnswers.length === 0 && Array.isArray(parsed["answers"])) {
    for (let i = 0; i < parsed["answers"].length; i += 1) {
      const entry = parsed["answers"][i]
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>
        const q = readStringArg(rec, ["question", "header"]) ?? questionSpecs[i]?.question
        const a = formatQuestionAnswerValue(rec["answer"] ?? rec["value"] ?? rec["selected"])
        if (q && a) {
          resolvedAnswers.push({ question: q, answer: a })
        }
      }
    }
  }

  // 3. Record `answers: Record<string, string | string[]>` or direct top-level map
  const mapCandidate: Record<string, unknown> | undefined =
    resolvedAnswers.length === 0 &&
    parsed["answers"] &&
    typeof parsed["answers"] === "object" &&
    !Array.isArray(parsed["answers"])
      ? (parsed["answers"] as Record<string, unknown>)
      : resolvedAnswers.length === 0 && parsed["ok"] !== false
        ? Object.fromEntries(
            Object.entries(parsed).filter(([k]) => !RESERVED_QUESTION_PAYLOAD_KEYS.has(k))
          )
        : undefined

  if (mapCandidate && Object.keys(mapCandidate).length > 0) {
    const consumedKeys = new Set<string>()
    for (let i = 0; i < questionSpecs.length; i += 1) {
      const spec = questionSpecs[i]!
      const candidateKeys = [
        spec.question,
        ...(spec.id ? [spec.id] : []),
        ...(spec.header ? [spec.header] : []),
        String(i)
      ]
      for (const key of candidateKeys) {
        if (Object.prototype.hasOwnProperty.call(mapCandidate, key) && !consumedKeys.has(key)) {
          const formatted = formatQuestionAnswerValue(mapCandidate[key])
          if (formatted) {
            consumedKeys.add(key)
            resolvedAnswers.push({ question: spec.question, answer: formatted })
            break
          }
        }
      }
    }
    for (const [key, rawVal] of Object.entries(mapCandidate)) {
      if (consumedKeys.has(key)) continue
      const formatted = formatQuestionAnswerValue(rawVal)
      if (formatted) {
        resolvedAnswers.push({ question: key, answer: formatted })
      }
    }
  }

  return resolvedAnswers.length > 0 ? { answers: resolvedAnswers } : undefined
}

/** `AskUserQuestion` renderer (`S3-31`). */
export function renderAskUserQuestionTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.questionInfo ?? extractParsedQuestionInfo(input, args)
  const argSummary = input.summary ?? ""

  if (input.state === "running" || input.state === "awaiting-approval") {
    return finalizePlan(input, ctx, {
      displayName: "AskUserQuestion",
      argSummary,
      badge: { label: "Waiting for user", tone: "info" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for user response…", "info")]
    })
  }

  if (info?.declined || input.outcome === "rejected" || input.outcome === "interrupted") {
    const reason = info?.declineReason ?? input.preview ?? "User declined questions"
    return finalizePlan(input, ctx, {
      displayName: "AskUserQuestion",
      argSummary,
      badge: { label: "Declined", tone: "warning" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, reason, "warning")]
    })
  }

  const answers = info?.answers ?? []
  const lines: Array<ToolRenderLine> = []
  if (answers.length > 0) {
    answers.forEach((item, idx) => {
      const gutter = idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(
        makeLine(gutter, `${item.question} → ${item.answer}`, "secondary", {
          styled: new StyledText([
            fg(ctx.theme.text.muted)(item.question),
            fg(ctx.theme.text.subtle)(" → "),
            bold(fg(ctx.theme.text.primary)(item.answer))
          ])
        })
      )
    })
  } else {
    const rawOut = readRawToolOutput(input)
    const parsed = tryParseJsonObject(rawOut)
    const parsedFallback = parsed ? readStringArg(parsed, ["summary", "error", "note"]) : undefined
    const fallback = (
      parsedFallback ??
      input.preview ??
      (parsed === undefined ? rawOut : undefined) ??
      "Answered"
    ).trim()
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        fallback,
        resolveEffectiveVisualState(input.state, input.outcome) === "error" ? "error" : "secondary"
      )
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "AskUserQuestion",
    argSummary,
    lines
  })
}
