import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  Input
} from "@openagentsinc/ui/primitives"

const MAX_QUICK_ANSWER_OPTIONS = 4
const MAX_QUICK_ANSWER_LENGTH = 40

const cleanOptionText = (raw: string): string =>
  raw
    .replace(/^[`"'(*\-\s]+/, "")
    .replace(/(?:,?\s+(?:or|and))?\s*$/i, "")
    .replace(/[`"').?!,;\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim()

const clampOptionLength = (value: string): string =>
  value.length <= MAX_QUICK_ANSWER_LENGTH
    ? value
    : `${value.slice(0, MAX_QUICK_ANSWER_LENGTH - 1).trimEnd()}…`

const finalizeOptions = (
  candidates: ReadonlyArray<string>,
  options?: { readonly allowTruncate?: boolean }
): ReadonlyArray<string> => {
  const allowTruncate = options?.allowTruncate ?? false
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of candidates) {
    const cleaned = cleanOptionText(raw)
    if (cleaned.length === 0) continue
    if (!allowTruncate && cleaned.length > MAX_QUICK_ANSWER_LENGTH) continue
    const finalText = clampOptionLength(cleaned)
    const dedupeKey = finalText.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    out.push(finalText)
    if (out.length >= MAX_QUICK_ANSWER_OPTIONS) break
  }
  return out.length >= 2 ? out : []
}

const splitChoiceList = (segment: string): ReadonlyArray<string> => {
  const firstClause = segment.split(/\r?\n/)[0]?.trim() ?? ""
  if (firstClause.length === 0) return []
  if (firstClause.includes("|")) {
    return firstClause.split(/\s*\|\s*/)
  }
  if (firstClause.includes(",")) {
    return firstClause.split(/,\s*(?:or\s+)?|\s+or\s+/i)
  }
  if (/\s+or\s+/i.test(firstClause)) {
    return firstClause.split(/\s+or\s+/i)
  }
  if (/\s+\/\s+/.test(firstClause) && !/https?:\/\//i.test(firstClause)) {
    return firstClause.split(/\s+\/\s+/)
  }
  return []
}

const CHOICE_COLON_PREFIX_RE =
  /\b(?:pick|choose|select|prefer|use|option|options|variant|variants|mode|modes|which|between|target|provider|format|strategy|approach|style|theme|plan|tier)\b/i

const CHOICE_VERB_FRAME_RE =
  /^(?:should\s+(?:we|i)\s+(?:use|pick|choose|keep|go\s+with|deploy\s+to|run|enable|add|switch\s+to|target|prefer)|do\s+you\s+(?:want|prefer)(?:\s+to\s+(?:use|pick|choose|keep|go\s+with|run|switch\s+to))?|would\s+you\s+(?:prefer|like)(?:\s+to\s+(?:use|pick|choose|keep|go\s+with|run|switch\s+to))?|which\s+(?:one\s+)?should\s+(?:we|i)\s+use\s*[:-]?\s*|(?:use|pick|choose|prefer|select|go\s+with)\s+)(.+?)\??$/i

const QUESTION_AUXILIARY_START_RE =
  /^(?:should|do|does|did|can|could|would|will|is|are|was|were|have|has|confirm)\b/i

const YES_NO_START_RE = /^(?:should\s+|do\s+you\s+want\s+|would\s+you\s+like\s+|confirm\s+)/i

export const extractQuickAnswerOptions = (
  blockedQuestion: string | null | undefined
): ReadonlyArray<string> => {
  if (!blockedQuestion) return []
  const text = blockedQuestion.trim()
  if (text.length === 0) return []

  // 1. Numbered inline/multiline options: "1) Stripe, 2) Paddle, 3) Manual" or "1. A\n2. B"
  const numberedMatches = Array.from(
    text.matchAll(/(?:^|[\s,;(])(?:\((\d+)\)|(\d+)[.)])\s+/g)
  )
  if (numberedMatches.length >= 2) {
    const rawItems: Array<string> = []
    for (let i = 0; i < numberedMatches.length; i++) {
      const curr = numberedMatches[i]!
      const next = numberedMatches[i + 1]
      const start = (curr.index ?? 0) + curr[0].length
      const end = next?.index ?? text.length
      let slice = text.slice(start, end).trim()
      if (!next) {
        const sentenceBreak = slice.search(/[.?!]\s+[A-Z]/)
        if (sentenceBreak > 0) {
          slice = slice.slice(0, sentenceBreak)
        }
      }
      rawItems.push(slice)
    }
    const extracted = finalizeOptions(rawItems, { allowTruncate: true })
    if (extracted.length >= 2) return extracted
  }

  // 1b. Multiline bulleted choices
  if (text.includes("\n")) {
    const bulletItems = text
      .split(/\r?\n/)
      .map((line) => /^\s*[-*•]\s+(.+)$/.exec(line)?.[1] ?? null)
      .filter((item): item is string => item !== null)
    if (bulletItems.length >= 2) {
      const extracted = finalizeOptions(bulletItems, { allowTruncate: true })
      if (extracted.length >= 2) return extracted
    }
  }

  // 2. Colon-introduced choice lists: "Pick a variant: A, B, C"
  const colonIdx = text.lastIndexOf(":")
  if (colonIdx > 0 && colonIdx < text.length - 1) {
    const prefix = text.slice(0, colonIdx)
    const suffix = text.slice(colonIdx + 1).trim()
    if (CHOICE_COLON_PREFIX_RE.test(prefix) || text.endsWith("?")) {
      const extracted = finalizeOptions(splitChoiceList(suffix))
      if (extracted.length >= 2) return extracted
    }
  }

  // 3. Inline "between X and Y" or "Should we use Option A or Option B?"
  const betweenMatch = /\bbetween\s+([^?,.;\n]+?)\s+and\s+([^?,.;\n]+)/i.exec(text)
  if (betweenMatch?.[1] && betweenMatch[2]) {
    const extracted = finalizeOptions([betweenMatch[1], betweenMatch[2]])
    if (extracted.length >= 2) return extracted
  }

  const verbFrameMatch = CHOICE_VERB_FRAME_RE.exec(text)
  if (verbFrameMatch?.[1]) {
    const extracted = finalizeOptions(splitChoiceList(verbFrameMatch[1]))
    if (extracted.length >= 2) return extracted
  }

  const directOrMatch = /^([^?,.;\n]{1,40})\s+or\s+([^?,.;\n]{1,40})\?$/i.exec(text)
  if (
    directOrMatch?.[1] &&
    directOrMatch[2] &&
    !QUESTION_AUXILIARY_START_RE.test(directOrMatch[1].trim())
  ) {
    const extracted = finalizeOptions([directOrMatch[1], directOrMatch[2]])
    if (extracted.length >= 2) return extracted
  }

  // 4. Yes / No confirmation questions
  if (YES_NO_START_RE.test(text)) {
    return ["Yes, proceed", "No, hold off"]
  }

  return []
}

export const ProjectTriageCardProps = Schema.Struct({
  thread: ProjectThreadSummary,
  selected: Schema.Boolean,
  answering: Schema.optional(Schema.Boolean),
  pendingSync: Schema.optional(Schema.Boolean)
})
export type ProjectTriageCardProps = typeof ProjectTriageCardProps.Type

export const ProjectTriageCardModel = Schema.Struct({
  quickReply: Schema.String,
  quickReplyOpen: Schema.Boolean
})
export type ProjectTriageCardModel = typeof ProjectTriageCardModel.Type

export const ProjectTriageCardMessage = UiSchema.TaggedEnum({
  ClickedOpenThread: {},
  ClickedQuickOption: { answer: Schema.String },
  ToggledQuickReply: {},
  UpdatedQuickReply: { value: Schema.String },
  SubmittedQuickReply: {},
  ClickedMergePrimaryPr: { prId: Schema.String },
  ClickedSettle: {},
  ClickedSnooze: { durationMs: Schema.Number },
  ClickedUnsnooze: {}
})
export type ProjectTriageCardMessage = typeof ProjectTriageCardMessage.Type

export const ProjectTriageCardEvents = UiSchema.TaggedEnum({
  SelectedThread: { conversationId: Schema.String },
  SubmittedQuickAnswer: { conversationId: Schema.String, answer: Schema.String },
  ClickedMergePr: { prId: Schema.String },
  RequestedSettleThread: { conversationId: Schema.String },
  RequestedSnoozeThread: { conversationId: Schema.String, durationMs: Schema.Number },
  RequestedUnsnoozeThread: { conversationId: Schema.String }
})
export type ProjectTriageCardEvents = typeof ProjectTriageCardEvents.Type

export const ProjectTriageCard = Html.component({
  name: "ProjectTriageCard",
  props: ProjectTriageCardProps,
  model: ProjectTriageCardModel,
  message: ProjectTriageCardMessage,
  events: ProjectTriageCardEvents,
  restore: false
}).make({
  init: () => ({
    quickReply: "",
    quickReplyOpen: false
  }),

  update: {
    ClickedOpenThread: ($) =>
      $.emit(
        ProjectTriageCardEvents.SelectedThread({
          conversationId: $.props.thread.conversationId
        })
      ),

    ClickedQuickOption: ($, { answer }) => {
      if ($.props.answering) return $.model
      const trimmed = answer.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({ quickReply: "", quickReplyOpen: false }).emit(
        ProjectTriageCardEvents.SubmittedQuickAnswer({
          conversationId: $.props.thread.conversationId,
          answer: trimmed
        })
      )
    },

    ToggledQuickReply: ($) => $.evolve({ quickReplyOpen: !$.model.quickReplyOpen }),

    UpdatedQuickReply: ($, { value }) => $.evolve({ quickReply: value }),

    SubmittedQuickReply: ($) => {
      if ($.props.answering) return $.model
      const answer = $.model.quickReply.trim()
      if (answer.length === 0) return $.model
      return $.evolve({ quickReply: "", quickReplyOpen: false }).emit(
        ProjectTriageCardEvents.SubmittedQuickAnswer({
          conversationId: $.props.thread.conversationId,
          answer
        })
      )
    },

    ClickedMergePrimaryPr: ($, { prId }) =>
      $.emit(ProjectTriageCardEvents.ClickedMergePr({ prId })),

    ClickedSettle: ($) =>
      $.emit(
        ProjectTriageCardEvents.RequestedSettleThread({
          conversationId: $.props.thread.conversationId
        })
      ),

    ClickedSnooze: ($, { durationMs }) =>
      $.emit(
        ProjectTriageCardEvents.RequestedSnoozeThread({
          conversationId: $.props.thread.conversationId,
          durationMs
        })
      ),

    ClickedUnsnooze: ($) =>
      $.emit(
        ProjectTriageCardEvents.RequestedUnsnoozeThread({
          conversationId: $.props.thread.conversationId
        })
      )
  },

  view: (h, model) => {
    const { thread, selected, answering, pendingSync } = h.props
    const isAnswering = Boolean(answering)
    const isPendingSync = Boolean(pendingSync)
    const isSnoozed =
      typeof thread.snoozedUntilMs === "number" && thread.snoozedUntilMs > Date.now()
    const pr = thread.prs[0]
    const isWaitingOnUser = thread.triageState === "waiting_on_user"
    const quickOptions = isWaitingOnUser
      ? extractQuickAnswerOptions(thread.blockedQuestion)
      : []
    const showQuickReplyInput =
      isWaitingOnUser && (model.quickReplyOpen || quickOptions.length === 0)
    const canInlineMerge =
      pr !== undefined &&
      thread.triageState === "ready_for_review" &&
      (pr.status === "open" || pr.status === "approved")

    return h.div
      .attrs({
        "data-testid": `overview-thread-card-${thread.conversationId}`
      })
      .class(
        selected
          ? "flex flex-col gap-2 rounded-xl border border-strong bg-surface-elevated p-3 transition-colors"
          : "flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3 transition-colors hover:border-default"
      )
      .children(
        h.div.class("flex items-start justify-between gap-2").children(
          h.div.class("flex min-w-0 items-center gap-1.5").children(
            thread.unread
              ? Badge(h, {
                color: "info",
                variant: "solid",
                size: "sm",
                pill: true,
                children: "•"
              })
              : null,
            h.span.class("truncate text-xs font-medium text-primary").children(thread.title)
          ),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            attrs: { "data-testid": `open-thread-btn-${thread.conversationId}` },
            onClick: ProjectTriageCardMessage.ClickedOpenThread(),
            children: [h.span("Open"), Icon(h, { name: "chevron-right", size: 12 })]
          })
        ),

        thread.blockedQuestion
          ? h.p.class("line-clamp-2 text-xs text-primary").children(thread.blockedQuestion)
          : thread.triageSummary.length > 0
            ? h.p.class("line-clamp-2 text-xs text-secondary").children(thread.triageSummary)
            : null,

        isWaitingOnUser
          ? h.div
            .attrs({ "data-testid": `triage-quick-actions-${thread.conversationId}` })
            .class("flex flex-col gap-1.5 pt-0.5")
            .children(
              quickOptions.length > 0
                ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                  ...quickOptions.map((option, idx) =>
                    Button(h, {
                      key: `opt-${idx}`,
                      color: "secondary",
                      variant: "soft",
                      size: "2xs",
                      pill: true,
                      disabled: isAnswering,
                      attrs: {
                        "data-testid": `triage-quick-opt-${thread.conversationId}-${idx}`
                      },
                      onClick: ProjectTriageCardMessage.ClickedQuickOption({
                        answer: option
                      }),
                      children: option
                    })
                  ),
                  Button(h, {
                    key: "reply-toggle",
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    disabled: isAnswering,
                    attrs: {
                      "data-testid": `triage-quick-reply-toggle-${thread.conversationId}`
                    },
                    onClick: ProjectTriageCardMessage.ToggledQuickReply(),
                    children: model.quickReplyOpen ? "Hide" : "Reply…"
                  })
                )
                : null,
              showQuickReplyInput
                ? h.div.class("flex items-center gap-1.5").children(
                  Input(h, {
                    value: model.quickReply,
                    placeholder: "Reply…",
                    size: "xs",
                    disabled: isAnswering,
                    className: "flex-1",
                    ariaLabel: "Quick reply",
                    testId: `triage-quick-reply-input-${thread.conversationId}`,
                    onInput: (value) =>
                      ProjectTriageCardMessage.UpdatedQuickReply({ value }),
                    onKeyDown: ({ key, shift, composing }) =>
                      key === "Enter" && !shift && !composing
                        ? ProjectTriageCardMessage.SubmittedQuickReply()
                        : undefined
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "2xs",
                    loading: isAnswering,
                    disabled: isAnswering || model.quickReply.trim().length === 0,
                    attrs: {
                      "aria-label": "Send quick reply",
                      "data-testid": `triage-quick-reply-send-${thread.conversationId}`
                    },
                    onClick: ProjectTriageCardMessage.SubmittedQuickReply(),
                    children: [Icon(h, { name: "send", size: 11 }), h.span("Send")]
                  })
                )
                : null
            )
          : null,

        h.div.class("flex flex-wrap items-center gap-1.5 text-[11px]").children(
          Badge(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            className: "font-mono",
            children: thread.branchName
          }),
          thread.progressTotal > 0
            ? Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              children: `${thread.progressDone}/${thread.progressTotal} steps`
            })
            : null,
          thread.executionTarget === "desktop"
            ? Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              attrs: { "data-testid": `triage-desktop-badge-${thread.conversationId}` },
              children: "Desktop"
            })
            : null,
          pr
            ? Badge(h, {
              color: pr.status === "merged" ? "discovery" : "info",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": `triage-pr-chip-${pr.id}` },
              children: `#${pr.prNumber} +${pr.additions} -${pr.deletions}`
            })
            : null,
          canInlineMerge && pr
            ? Button(h, {
              color: "success",
              variant: "soft",
              size: "2xs",
              pill: true,
              attrs: { "data-testid": `triage-merge-pr-btn-${pr.id}` },
              onClick: ProjectTriageCardMessage.ClickedMergePrimaryPr({ prId: pr.id }),
              children: "Merge"
            })
            : null,
          thread.artifactCount > 0
            ? Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              children: `${thread.artifactCount} artifact${thread.artifactCount === 1 ? "" : "s"}`
            })
            : null,
          isSnoozed
            ? Badge(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              attrs: { "data-testid": `triage-snoozed-badge-${thread.conversationId}` },
              children: "Snoozed"
            })
            : null,
          isPendingSync
            ? Badge(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              attrs: { "data-testid": `triage-pending-sync-${thread.conversationId}` },
              children: "Pending sync"
            })
            : null,
          thread.triageState !== "resolved"
            ? h.div.class("ml-auto flex items-center gap-1").children(
              isSnoozed
                ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": `triage-unsnooze-btn-${thread.conversationId}` },
                  onClick: ProjectTriageCardMessage.ClickedUnsnooze(),
                  children: "Unsnooze"
                })
                : Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": `triage-snooze-btn-${thread.conversationId}` },
                  onClick: ProjectTriageCardMessage.ClickedSnooze({ durationMs: 60 * 60 * 1000 }),
                  children: "Snooze"
                }),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": `triage-settle-btn-${thread.conversationId}` },
                onClick: ProjectTriageCardMessage.ClickedSettle(),
                children: "Settle"
              })
            )
            : null
        )
      )
  }
})
