import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "../icons/index.ts"
import { InspectorCard } from "../InspectorCard.ts"
import { MoreMenu } from "../Menu.ts"
import { Button, Input } from "../primitives/index.ts"
import type { RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import {
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphRing,
  SplineGraphState
} from "../SplineGraph.ts"
import { countWords } from "../WordBudget.ts"
import { WordSwitcher } from "../WordSwitcher.ts"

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

/**
 * Project triage (docs/design/2026-12-07-TRANSITION-ROADMAP.md 6.4).
 *
 * Every thread of a project is one ring row: the ring is its state, then its
 * title and one muted value. Selecting a row shows an `InspectorCard` with the
 * one action that fits its state. Every other action is behind the row's
 * `···`. The same threads draw as a radial graph around the project.
 */
export const ProjectTriageProps = Schema.Struct({
  projectName: Schema.String,
  threads: Schema.Array(ProjectThreadSummary),
  answeringThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  pendingSyncThreadIds: Schema.optional(Schema.Array(Schema.String)),
  /** A tighter graph for a phone. */
  compact: Schema.optional(Schema.Boolean),
  /** The width the graph must fit, in px. */
  fitWidth: Schema.optional(Schema.Number),
  /** Threads can only be opened: no menu, no merge and no answers. */
  readOnly: Schema.optional(Schema.Boolean),
  /** The prefix of each row's test id. Defaults to `overview-thread-card`. */
  rowTestIdPrefix: Schema.optional(Schema.String),
  /** The view it opens in. Defaults to `list`. */
  initialView: Schema.optional(Schema.Literals(["list", "graph"])),
  /** The thread it opens with selected. Defaults to none. */
  initialSelectedId: Schema.optional(Schema.String)
})
export type ProjectTriageProps = typeof ProjectTriageProps.Type

export const ProjectTriageModel = Schema.Struct({
  graph: SplineGraphState,
  quickReply: Schema.String,
  quickReplyOpen: Schema.Boolean
})
export type ProjectTriageModel = typeof ProjectTriageModel.Type

export const ProjectTriageMessage = UiSchema.TaggedEnum({
  ChangedGraph: { state: SplineGraphState },
  PickedAction: { conversationId: Schema.String, action: Schema.String },
  ClickedQuickOption: { conversationId: Schema.String, answer: Schema.String },
  ToggledQuickReply: {},
  UpdatedQuickReply: { value: Schema.String },
  SubmittedQuickReply: { conversationId: Schema.String }
})
export type ProjectTriageMessage = typeof ProjectTriageMessage.Type

export const ProjectTriageEvents = UiSchema.TaggedEnum({
  SelectedThread: { conversationId: Schema.String },
  SubmittedQuickAnswer: { conversationId: Schema.String, answer: Schema.String },
  ClickedMergePr: { prId: Schema.String },
  RequestedSettleThread: { conversationId: Schema.String },
  RequestedSnoozeThread: { conversationId: Schema.String, durationMs: Schema.Number },
  RequestedUnsnoozeThread: { conversationId: Schema.String }
})
export type ProjectTriageEvents = typeof ProjectTriageEvents.Type

const TRIAGE_ORDER: ReadonlyArray<ProjectThreadSummary["triageState"]> = [
  "waiting_on_user",
  "ready_for_review",
  "working",
  "idle",
  "resolved"
]

/** Threads in triage order: what waits on you first, what is resolved last. */
export const orderTriageThreads = (
  threads: ReadonlyArray<ProjectThreadSummary>
): ReadonlyArray<ProjectThreadSummary> =>
  TRIAGE_ORDER.flatMap((state) => threads.filter((thread) => thread.triageState === state))

const TRIAGE_STATE_LABEL: Record<ProjectThreadSummary["triageState"], string> = {
  waiting_on_user: "Waiting on you",
  ready_for_review: "Ready for review",
  working: "Working",
  idle: "Idle",
  resolved: "Resolved"
}

const TRIAGE_GRAPH_RING: Record<ProjectThreadSummary["triageState"], SplineGraphRing> = {
  waiting_on_user: "warn",
  ready_for_review: "ok",
  working: "working",
  idle: "idle",
  resolved: "idle"
}

/** The ring that states a thread's triage state. */
export const triageThreadRing = (thread: ProjectThreadSummary): RingGlyphOptions => {
  const label = TRIAGE_STATE_LABEL[thread.triageState]
  switch (thread.triageState) {
    case "waiting_on_user":
      return { state: "semantic", tone: "warn", label }
    case "ready_for_review":
      return { state: "semantic", tone: "ok", label }
    case "working":
      return { state: "working", label }
    case "idle":
      return { state: "idle", label }
    case "resolved":
      return { state: "idle", settled: true, label }
  }
}

const isSnoozed = (thread: ProjectThreadSummary): boolean =>
  typeof thread.snoozedUntilMs === "number" && thread.snoozedUntilMs > Date.now()

const mergeablePr = (thread: ProjectThreadSummary) => {
  const pr = thread.prs[0]
  return pr !== undefined &&
      thread.triageState === "ready_for_review" &&
      (pr.status === "open" || pr.status === "approved")
    ? pr
    : undefined
}

/** The one muted value of a thread row. */
export const triageThreadValue = (
  thread: ProjectThreadSummary,
  pendingSync: boolean
): string | undefined =>
  pendingSync
    ? "Pending sync"
    : isSnoozed(thread)
    ? "Snoozed"
    : thread.unread
    ? "New"
    : thread.progressTotal > 0
    ? `${thread.progressDone}/${thread.progressTotal} steps`
    : thread.prs[0] !== undefined
    ? `#${thread.prs[0].prNumber}`
    : undefined

type Bullets = readonly [] | readonly [string] | readonly [string, string] | readonly [string, string, string] | readonly [string, string, string, string]

/** At most 4 facts about a thread, the most useful first. */
export const triageThreadBullets = (thread: ProjectThreadSummary): Bullets => {
  const pr = thread.prs[0]
  const all = [
    pr !== undefined ? `#${pr.prNumber} +${pr.additions} -${pr.deletions}` : null,
    thread.progressTotal > 0 ? `${thread.progressDone}/${thread.progressTotal} steps` : null,
    thread.branchName.length > 0 ? thread.branchName : null,
    thread.executionTarget === "desktop" ? "Desktop" : null,
    thread.artifactCount > 0
      ? `${thread.artifactCount} artifact${thread.artifactCount === 1 ? "" : "s"}`
      : null
  ].filter((bullet): bullet is string => bullet !== null)
  return all.slice(0, 4) as unknown as Bullets
}

const clipWords = (text: string, max: number): string => {
  const words = text.trim().split(/\s+/)
  if (countWords(text) <= max) return text.trim()
  return `${words.slice(0, max).join(" ")}…`
}

const ROOT_ID = "__project__"

export const ProjectTriage = Html.component({
  name: "ProjectTriage",
  props: ProjectTriageProps,
  model: ProjectTriageModel,
  message: ProjectTriageMessage,
  events: ProjectTriageEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    graph: {
      ...SPLINE_GRAPH_INITIAL_STATE,
      view: props.initialView ?? ("list" as const),
      selectedId: props.initialSelectedId ?? null
    },
    quickReply: "",
    quickReplyOpen: false
  }),

  update: {
    ChangedGraph: ($, { state }) =>
      $.evolve({
        // The project itself has no inspector.
        graph: state.selectedId === ROOT_ID ? { ...state, selectedId: null } : state,
        ...(state.selectedId !== $.model.graph.selectedId
          ? { quickReply: "", quickReplyOpen: false }
          : {})
      }),

    PickedAction: ($, { conversationId, action }) => {
      const thread = $.props.threads.find((entry) => entry.conversationId === conversationId)
      if (thread === undefined) return $.model
      switch (action) {
        case "open":
          return $.emit(ProjectTriageEvents.SelectedThread({ conversationId }))
        case "merge": {
          const pr = mergeablePr(thread)
          return pr === undefined
            ? $.model
            : $.emit(ProjectTriageEvents.ClickedMergePr({ prId: pr.id }))
        }
        case "snooze":
          return $.emit(
            ProjectTriageEvents.RequestedSnoozeThread({ conversationId, durationMs: 60 * 60 * 1000 })
          )
        case "unsnooze":
          return $.emit(ProjectTriageEvents.RequestedUnsnoozeThread({ conversationId }))
        case "settle":
          return $.emit(ProjectTriageEvents.RequestedSettleThread({ conversationId }))
        default:
          return $.model
      }
    },

    ClickedQuickOption: ($, { conversationId, answer }) => {
      if ($.props.answeringThreadId === conversationId) return $.model
      const trimmed = answer.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({ quickReply: "", quickReplyOpen: false }).emit(
        ProjectTriageEvents.SubmittedQuickAnswer({ conversationId, answer: trimmed })
      )
    },

    ToggledQuickReply: ($) => $.evolve({ quickReplyOpen: !$.model.quickReplyOpen }),

    UpdatedQuickReply: ($, { value }) => $.evolve({ quickReply: value }),

    SubmittedQuickReply: ($, { conversationId }) => {
      if ($.props.answeringThreadId === conversationId) return $.model
      const answer = $.model.quickReply.trim()
      if (answer.length === 0) return $.model
      return $.evolve({ quickReply: "", quickReplyOpen: false }).emit(
        ProjectTriageEvents.SubmittedQuickAnswer({ conversationId, answer })
      )
    }
  },

  view: (h, model) => {
    const props = h.props
    const threads = orderTriageThreads(props.threads)
    const pending = new Set(props.pendingSyncThreadIds ?? [])
    const view = model.graph.view
    const readOnly = props.readOnly === true
    const rowPrefix = props.rowTestIdPrefix ?? "overview-thread-card"
    const selected = threads.find((thread) => thread.conversationId === model.graph.selectedId)

    const select = (conversationId: string) =>
      ProjectTriageMessage.ChangedGraph({
        state: {
          ...model.graph,
          focusedId: conversationId,
          selectedId: model.graph.selectedId === conversationId ? null : conversationId
        }
      })

    const more = (thread: ProjectThreadSummary) => {
      const id = thread.conversationId
      const pr = mergeablePr(thread)
      return MoreMenu(h, {
        key: `triage-more-${id}`,
        label: `More for ${thread.title}`,
        align: "end",
        testId: `triage-more-${id}`,
        items: [
          { value: "open", label: "Open", testId: `open-thread-btn-${id}` },
          ...(pr !== undefined
            ? [{ value: "merge", label: "Merge", testId: `triage-merge-pr-btn-${pr.id}` }]
            : []),
          ...(thread.triageState === "resolved"
            ? []
            : [
              isSnoozed(thread)
                ? { value: "unsnooze", label: "Unsnooze", testId: `triage-unsnooze-btn-${id}` }
                : { value: "snooze", label: "Snooze", testId: `triage-snooze-btn-${id}` },
              { value: "settle", label: "Settle", testId: `triage-settle-btn-${id}` }
            ])
        ],
        onPick: (action) => ProjectTriageMessage.PickedAction({ conversationId: id, action })
      })
    }

    const answer = (thread: ProjectThreadSummary) => {
      if (thread.triageState !== "waiting_on_user") return null
      const id = thread.conversationId
      if (readOnly) {
        return thread.blockedQuestion
          ? h.p.class("text-sm text-primary").children(thread.blockedQuestion)
          : null
      }
      const answering = props.answeringThreadId === id
      const options = extractQuickAnswerOptions(thread.blockedQuestion)
      const showInput = model.quickReplyOpen || options.length === 0
      return h.div
        .attrs({ "data-testid": `triage-quick-actions-${id}` })
        .class("flex flex-col gap-2")
        .children(
          thread.blockedQuestion
            ? h.p.class("text-sm text-primary").children(thread.blockedQuestion)
            : null,
          options.length > 0
            ? h.div.class("flex flex-wrap items-center gap-1.5").children(
              ...options.map((option, idx) =>
                Button(h, {
                  key: `opt-${idx}`,
                  color: "secondary",
                  variant: "outline",
                  size: "2xs",
                  disabled: answering,
                  attrs: { "data-testid": `triage-quick-opt-${id}-${idx}` },
                  onClick: ProjectTriageMessage.ClickedQuickOption({
                    conversationId: id,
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
                disabled: answering,
                attrs: { "data-testid": `triage-quick-reply-toggle-${id}` },
                onClick: ProjectTriageMessage.ToggledQuickReply(),
                children: model.quickReplyOpen ? "Hide" : "Reply"
              })
            )
            : null,
          showInput
            ? h.div.class("flex items-center gap-1.5").children(
              Input(h, {
                value: model.quickReply,
                placeholder: "Reply",
                size: "xs",
                disabled: answering,
                className: "flex-1",
                ariaLabel: "Quick reply",
                testId: `triage-quick-reply-input-${id}`,
                onInput: (value) => ProjectTriageMessage.UpdatedQuickReply({ value }),
                onKeyDown: ({ key, shift, composing }) =>
                  key === "Enter" && !shift && !composing
                    ? ProjectTriageMessage.SubmittedQuickReply({ conversationId: id })
                    : undefined
              }),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "2xs",
                uniform: true,
                loading: answering,
                disabled: answering || model.quickReply.trim().length === 0,
                attrs: {
                  "aria-label": "Send quick reply",
                  "data-testid": `triage-quick-reply-send-${id}`
                },
                onClick: ProjectTriageMessage.SubmittedQuickReply({ conversationId: id }),
                children: Icon(h, { name: "send", size: 12 })
              })
            )
            : null
        )
    }

    const inspector = (thread: ProjectThreadSummary) => {
      const id = thread.conversationId
      const pr = readOnly ? undefined : mergeablePr(thread)
      const summary = thread.triageState === "waiting_on_user" && thread.blockedQuestion
        ? ""
        : thread.triageSummary
      return h.div
        .key(`triage-inspector-${id}`)
        .class("flex flex-col gap-3")
        .attrs({ "data-testid": `triage-inspector-${id}` })
        .children(
          InspectorCard(h, {
            name: clipWords(thread.title, 3),
            ring: triageThreadRing(thread),
            bullets: triageThreadBullets(thread),
            ...(summary.trim().length > 0 ? { summary: clipWords(summary, 12) } : {}),
            action: pr !== undefined
              ? {
                label: "Merge",
                onPress: ProjectTriageMessage.PickedAction({ conversationId: id, action: "merge" })
              }
              : {
                label: "Open",
                onPress: ProjectTriageMessage.PickedAction({ conversationId: id, action: "open" })
              },
            testId: `triage-inspector-card-${id}`
          }),
          answer(thread)
        )
    }

    const switcher = WordSwitcher(h, {
      key: "triage-view",
      label: "View",
      words: [
        { value: "list", word: "List" },
        { value: "graph", word: "Graph" }
      ],
      value: view,
      onSelect: (value) => ProjectTriageMessage.ChangedGraph({ state: { ...model.graph, view: value } }),
      testId: "triage-view"
    })

    if (view === "graph") {
      // The switch stays above the graph, where the list has it: the graph's
      // own rail hides on a phone, and a hidden switch would trap the view.
      return h.div
        .class("oa-project-triage flex flex-col gap-2")
        .attrs({ "data-testid": "project-triage", "data-view": "graph" })
        .children(
          switcher,
          h.div.style(props.compact === true ? { minHeight: "320px" } : { height: "440px" }).children(SplineGraph(h, {
            label: "Threads",
            rootId: ROOT_ID,
            nodes: [
              { id: ROOT_ID, label: clipWords(props.projectName, 3), ring: "current", stateLabel: "Project" },
              ...threads.map((thread) => ({
                id: thread.conversationId,
                label: clipWords(thread.title, 3),
                ring: TRIAGE_GRAPH_RING[thread.triageState],
                kind: "agent" as const,
                stateLabel: TRIAGE_STATE_LABEL[thread.triageState]
              }))
            ],
            edges: threads.map((thread) => ({ from: ROOT_ID, to: thread.conversationId })),
            running: threads.some((thread) => thread.triageState === "working"),
            compact: props.compact === true,
            fitWidth: props.fitWidth,
            state: model.graph,
            onState: (state) => ProjectTriageMessage.ChangedGraph({ state }),
            inspector: selected !== undefined ? inspector(selected) : undefined,
            testId: "triage-graph"
          }))
        )
    }

    return h.div
      .class("oa-project-triage flex flex-col gap-2")
      .attrs({ "data-testid": "project-triage", "data-view": "list" })
      .children(
        switcher,
        RowList(h, {
          label: "Threads",
          testId: "triage-list",
          children: threads.flatMap((thread) => {
            const id = thread.conversationId
            const value = triageThreadValue(thread, pending.has(id))
            const isSelected = selected?.conversationId === id
            return [
              Row(h, {
                key: `triage-row-${id}`,
                size: "settings",
                ring: triageThreadRing(thread),
                pair: {
                  primary: thread.title,
                  ...(value !== undefined ? { muted: value } : {}),
                  ...(pending.has(id)
                    ? { testId: `triage-pending-sync-${id}` }
                    : isSnoozed(thread)
                    ? { testId: `triage-snoozed-badge-${id}` }
                    : {})
                },
                selected: isSelected,
                onSelect: select(id),
                ...(readOnly ? {} : { control: more(thread) }),
                testId: `${rowPrefix}-${id}`
              }),
              isSelected
                ? h.div.key(`triage-detail-${id}`).class("px-2 pb-3 pt-1").children(inspector(thread))
                : null
            ]
          })
        })
      )
  }
})
