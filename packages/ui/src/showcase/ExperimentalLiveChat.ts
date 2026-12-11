import { toast } from "@ui-sdk/web"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import { ChatMessage, PendingPermit, TodoItem } from "@openagentsinc/shared/wire.ts"
import { formatTurnInfoText } from "../ai/Message.ts"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import {
  UiAccordion,
  UiAccordionHeader,
  UiAccordionItem,
  UiAccordionPanel,
  UiAccordionTrigger,
  UiButton,
  UiCollapsible,
  UiCollapsiblePanel,
  UiCollapsibleTrigger,
  UiInput,
  UiMenu,
  UiMenuContent,
  UiMenuItem,
  UiMenuTrigger,
  UiOverlayHost,
  UiSegmentedControl,
  UiSegmentedControlIndicator,
  UiSegmentedControlItem,
  UiSelect,
  UiSelectContent,
  UiSelectGroup,
  UiSelectGroupLabel,
  UiSelectItem,
  UiSelectItemIndicator,
  UiSelectTrigger,
  UiSelectValue,
  UiTabs,
  UiTabsList,
  UiTabsPanel,
  UiTabsTab,
  UiTextarea,
  UiToggle,
  UiToolbar,
  UiToolbarButton,
  UiTooltip,
  UiTooltipContent,
  UiTooltipTrigger
} from "../experimental/uiSdkElements.ts"

export const ExperimentalModelOption = Schema.Struct({
  value: Schema.String,
  modelId: Schema.String,
  label: Schema.String,
  provider: Schema.String,
  badge: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  providerAccountId: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String)
})
export type ExperimentalModelOption = typeof ExperimentalModelOption.Type

export const ExperimentalConversationSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspace: Schema.optional(Schema.String)
})
export type ExperimentalConversationSummary = typeof ExperimentalConversationSummary.Type

export const ExperimentalLiveChatProps = Schema.Struct({
  sessionId: Schema.String,
  sessionTitle: Schema.String,
  envName: Schema.String,
  sidebarOpen: Schema.Boolean,
  conversations: Schema.Array(ExperimentalConversationSummary),
  messages: Schema.Array(ChatMessage),
  todos: Schema.Array(TodoItem),
  mentionFiles: Schema.Array(Schema.String),
  promptHistory: Schema.Array(Schema.String),
  pendingPromptText: Schema.NullOr(Schema.String),
  running: Schema.Boolean,
  phaseLabel: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  modelId: Schema.String,
  modelOptions: Schema.Array(ExperimentalModelOption),
  mode: Schema.Literals(["build", "plan", "ask"]),
  thinking: Schema.Boolean,
  gated: Schema.Boolean,
  contextPct: Schema.Number,
  pendingPermit: Schema.NullOr(PendingPermit),
  creditsBadge: Schema.NullOr(Schema.String),
  userLabel: Schema.String,
  signedIn: Schema.Boolean,
  fullChatCopyText: Schema.String,
  showZeroCreditsBanner: Schema.Boolean
})
export type ExperimentalLiveChatProps = typeof ExperimentalLiveChatProps.Type

export const ExperimentalLiveChatEvents = UiSchema.TaggedEnum({
  SubmittedPrompt: {
    text: Schema.String,
    attachedFiles: Schema.Array(Schema.String)
  },
  StoppedRun: {},
  ChangedModel: {
    modelId: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ChangedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ToggledThinking: { pressed: Schema.Boolean },
  ToggledGated: {},
  ToggledSidebar: {},
  SelectedConversation: { id: Schema.String },
  RequestedNewChat: {},
  RequestedOpenEnvironments: {},
  RequestedOpenSettings: {},
  RequestedSignOut: {},
  ResolvedPermit: {
    ticket: Schema.Number,
    answer: Schema.Boolean,
    option: Schema.optional(Schema.String)
  }
})

const LiveChatModel = Schema.Struct({
  draft: Schema.String,
  attachedFiles: Schema.Array(Schema.String),
  sidebarSearch: Schema.String,
  findOpen: Schema.Boolean,
  findQuery: Schema.String,
  todosOpen: Schema.Boolean,
  historyIndex: Schema.Number,
  openReasoningIds: Schema.Array(Schema.String),
  openToolsByMsg: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  toolTabById: Schema.Record(Schema.String, Schema.Literals(["output", "input"]))
})

const LiveChatMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  RecalledPreviousPrompt: {},
  SubmittedDraft: {},
  SubmittedSuggestion: { text: Schema.String },
  AttachedFile: { path: Schema.String },
  RemovedAttachedFile: { path: Schema.String },
  UpdatedSidebarSearch: { value: Schema.String },
  ToggledFind: {},
  UpdatedFindQuery: { value: Schema.String },
  ToggledTodos: { open: Schema.Boolean },
  ClickedStop: {},
  SelectedModel: { modelId: Schema.String },
  SelectedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ToggledThinking: { pressed: Schema.Boolean },
  ClickedToggleGated: {},
  ClickedToggleSidebar: {},
  ClickedConversation: { id: Schema.String },
  ClickedNewChat: {},
  ClickedEnvironments: {},
  ClickedSettings: {},
  ClickedSignOut: {},
  ClickedPermit: {
    ticket: Schema.Number,
    answer: Schema.Boolean,
    option: Schema.optional(Schema.String)
  },
  ToggledReasoning: { msgId: Schema.String, open: Schema.Boolean },
  ChangedOpenTools: { msgId: Schema.String, ids: Schema.Array(Schema.String) },
  ChangedToolTab: { toolKey: Schema.String, tab: Schema.Literals(["output", "input"]) },
  CopiedText: { label: Schema.String, text: Schema.String }
})

const STARTER_SUGGESTIONS = [
  {
    title: "Review recent changes",
    sub: "Summarize modified files and risks",
    prompt: "Review recent changes in this workspace and summarize any risks."
  },
  {
    title: "Run project checks",
    sub: "Typecheck, lint, and run tests",
    prompt: "Run the project checks and report any failures."
  },
  {
    title: "Map the codebase",
    sub: "Key entry points and modules",
    prompt: "Map the key entry points and architecture of this workspace."
  },
  {
    title: "Debug an issue",
    sub: "Inspect logs and trace root cause",
    prompt: "Help me diagnose the latest error in this workspace."
  }
] as const

const CopyLiveTextCommand = Command.make(
  "ui/ExperimentalLiveChat/CopyText",
  { args: { label: Schema.String, text: Schema.String } },
  ({ label, text }) =>
    Effect.sync(() => {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        void navigator.clipboard.writeText(text).catch(() => {})
      }
      if (typeof document !== "undefined") {
        toast.success(`Copied ${label}`)
      }
      return Component.noop
    })
)

interface NormalizedTool {
  readonly id: string
  readonly kind: "command" | "view"
  readonly verb: string
  readonly target: string
  readonly status: "running" | "done" | "error"
  readonly output: string
  readonly inputJson: string
}

const normalizeTools = (msg: ChatMessage): ReadonlyArray<NormalizedTool> => {
  const fromActivity = (msg.activity ?? []).filter(
    (item) => item.kind === "command" || item.kind === "view"
  )
  if (fromActivity.length > 0) {
    return fromActivity.map((item, idx) => {
      const kind = item.kind === "view" ? "view" : "command"
      const running = item.running === true
      const failed =
        !running &&
        (item.timedOut === true ||
          (item.exit !== undefined && item.exit !== null && item.exit !== 0) ||
          (kind === "view" && item.found === false))
      const target =
        kind === "view" ? (item.path?.trim() || "file") : (item.command?.trim() || "command")
      return {
        id: item.id || `${msg.id}-act-${idx}`,
        kind,
        verb: kind === "view" ? "Read" : "Ran",
        target,
        status: running ? "running" : failed ? "error" : "done",
        output: item.output ?? (running ? "Running..." : "(no output)"),
        inputJson: JSON.stringify(
          {
            kind,
            ...(item.command ? { command: item.command } : {}),
            ...(item.path ? { path: item.path } : {}),
            ...(item.exit !== undefined ? { exit: item.exit } : {}),
            ...(item.timedOut ? { timedOut: true } : {})
          },
          null,
          2
        )
      }
    })
  }
  return msg.tools.map((tool) => {
    const running = msg.streaming && tool.exit === null && !tool.timedOut && tool.kind === "command"
    const failed =
      !running &&
      (tool.timedOut ||
        (tool.exit !== null && tool.exit !== 0) ||
        (tool.kind === "view" && !tool.found))
    const target =
      tool.kind === "view" ? (tool.path.trim() || "file") : (tool.command.trim() || "command")
    return {
      id: tool.id,
      kind: tool.kind,
      verb: tool.kind === "view" ? "Read" : "Ran",
      target,
      status: running ? "running" : failed ? "error" : "done",
      output: tool.output || (running ? "Running..." : "(no output)"),
      inputJson: JSON.stringify(
        {
          kind: tool.kind,
          ...(tool.command ? { command: tool.command } : {}),
          ...(tool.path ? { path: tool.path } : {}),
          ...(tool.exit !== null ? { exit: tool.exit } : {}),
          ...(tool.timedOut ? { timedOut: true } : {})
        },
        null,
        2
      )
    }
  })
}

const extractReasoning = (msg: ChatMessage): string => {
  if (msg.thinking.trim().length > 0) return msg.thinking.trim()
  const thoughts = (msg.activity ?? [])
    .filter((item) => item.kind === "thought" && item.text && item.text.trim().length > 0)
    .map((item) => item.text!.trim())
  return thoughts.join("\n\n")
}

interface TextSegment {
  readonly kind: "text" | "code"
  readonly lang?: string
  readonly content: string
}

const parseMessageSegments = (raw: string): ReadonlyArray<TextSegment> => {
  const segments: Array<TextSegment> = []
  const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g
  let lastIndex = 0
  for (const match of raw.matchAll(fenceRe)) {
    const idx = match.index ?? 0
    if (idx > lastIndex) {
      const text = raw.slice(lastIndex, idx).trim()
      if (text.length > 0) segments.push({ kind: "text", content: text })
    }
    const lang = (match[1] ?? "").trim()
    segments.push({
      kind: "code",
      ...(lang.length > 0 ? { lang } : {}),
      content: (match[2] ?? "").replace(/\n$/, "")
    })
    lastIndex = idx + match[0].length
  }
  const tail = raw.slice(lastIndex).trim()
  if (tail.length > 0) segments.push({ kind: "text", content: tail })
  return segments
}

const renderInlineMarkdown = (
  h: Html.H<typeof LiveChatMessage.Type>,
  text: string
): Array<UiSlot<typeof LiveChatMessage.Type>> => {
  const tokens: Array<UiSlot<typeof LiveChatMessage.Type>> = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let cursor = 0
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    if (idx > cursor) tokens.push(text.slice(cursor, idx))
    const raw = match[0]
    if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push(h.strong.children(raw.slice(2, -2)))
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push(h.code.class("oa-exp-inline-code").children(raw.slice(1, -1)))
    }
    cursor = idx + raw.length
  }
  if (cursor < text.length) tokens.push(text.slice(cursor))
  return tokens
}

const renderMarkdownBlocks = (
  h: Html.H<typeof LiveChatMessage.Type>,
  keyPrefix: string,
  text: string
): Array<UiSlot<typeof LiveChatMessage.Type>> => {
  const blocks = text.split(/\n{2,}/)
  return blocks.map((block, bIdx) => {
    const trimmed = block.trim()
    const lines = trimmed.split("\n")
    if (lines.length === 1 && /^#{1,3}\s+/.test(trimmed)) {
      return h.h3
        .key(`${keyPrefix}-h-${bIdx}`)
        .class("oa-exp-md-heading")
        .children(...renderInlineMarkdown(h, trimmed.replace(/^#{1,3}\s+/, "")))
    }
    if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
      return h.ul
        .key(`${keyPrefix}-ul-${bIdx}`)
        .class("oa-exp-md-list")
        .children(
          ...lines.map((line, lIdx) =>
            h.li
              .key(`${keyPrefix}-li-${bIdx}-${lIdx}`)
              .children(...renderInlineMarkdown(h, line.replace(/^\s*[-*]\s+/, "")))
          )
        )
    }
    return h.p
      .key(`${keyPrefix}-p-${bIdx}`)
      .class("oa-exp-prose")
      .children(...renderInlineMarkdown(h, trimmed))
  })
}

const basenameOf = (filePath: string): string => {
  const parts = filePath.split("/")
  return parts[parts.length - 1] ?? filePath
}

const toolIconFor = (kind: "command" | "view"): IconName =>
  kind === "command" ? "terminal" : "code"

const statusLabelFor = (status: "running" | "done" | "error"): string =>
  status === "running" ? "Running" : status === "error" ? "Failed" : "Done"

const renderLiveTools = (
  h: Html.H<typeof LiveChatMessage.Type>,
  msg: ChatMessage,
  model: typeof LiveChatModel.Type
) => {
  const tools = normalizeTools(msg)
  if (tools.length === 0) return null
  const openIds = model.openToolsByMsg[msg.id] ?? []

  return h.div.class("oa-exp-tool-group").children(
    UiAccordion(h)
      .multiple(true)
      .value(openIds)
      .on("valuechange", ({ value }) =>
        LiveChatMessage.ChangedOpenTools({ msgId: msg.id, ids: value })
      )
      .children(
        ...tools.map((tool) => {
          const isOpen = openIds.includes(tool.id)
          const toolKey = `${msg.id}:${tool.id}`
          const activeTab = model.toolTabById[toolKey] ?? "output"
          return UiAccordionItem(h)
            .key(tool.id)
            .attr("value", tool.id)
            .children(
              UiAccordionHeader(h).children(
                h.h3.children(
                  UiAccordionTrigger(h).children(
                    h.button
                      .attr("type", "button")
                      .attr("aria-expanded", `${isOpen}`)
                      .children(
                        h.span.class("oa-exp-tool-summary").children(
                          h.span
                            .class("oa-exp-tool-icon")
                            .attr("aria-hidden", "true")
                            .children(Icon(h, { name: toolIconFor(tool.kind), size: 14 })),
                          h.span.class("oa-exp-tool-verb").children(tool.verb),
                          h.code.class("oa-exp-tool-target").children(tool.target)
                        ),
                        h.span.class("oa-exp-tool-meta").children(
                          h.span.class("oa-exp-tool-status").children(
                            h.span
                              .class("oa-exp-tool-dot")
                              .attr("data-status", tool.status)
                              .attr("aria-hidden", "true"),
                            h.span.children(statusLabelFor(tool.status))
                          )
                        )
                      )
                  )
                )
              ),
              UiAccordionPanel(h)
                .class("oa-exp-tool-panel")
                .attr("hidden", isOpen ? undefined : "")
                .children(
                  UiTabs(h)
                    .value(activeTab)
                    .on("valuechange", ({ value }) =>
                      value === "output" || value === "input"
                        ? LiveChatMessage.ChangedToolTab({ toolKey, tab: value })
                        : undefined
                    )
                    .children(
                      h.div.class("oa-exp-tool-tabs-bar").children(
                        UiTabsList(h)
                          .attr("aria-label", `${tool.verb} details`)
                          .children(
                            UiTabsTab(h)
                              .attr("value", "output")
                              .children(h.button.attr("type", "button").children("Output")),
                            UiTabsTab(h)
                              .attr("value", "input")
                              .children(h.button.attr("type", "button").children("Parameters"))
                          ),
                        h.span.class("oa-exp-icon-btn").children(
                          UiButton(h)
                            .on("action", () =>
                              LiveChatMessage.CopiedText({
                                label: activeTab === "output" ? "tool output" : "tool input",
                                text: activeTab === "output" ? tool.output : tool.inputJson
                              })
                            )
                            .children(
                              h.button
                                .attr("type", "button")
                                .attr("aria-label", `Copy ${tool.verb} ${activeTab}`)
                                .children(Icon(h, { name: "copy", size: 14 }))
                            )
                        )
                      ),
                      UiTabsPanel(h)
                        .attr("value", "output")
                        .children(h.pre.class("oa-exp-tool-pre").children(tool.output)),
                      UiTabsPanel(h)
                        .attr("value", "input")
                        .children(h.pre.class("oa-exp-tool-pre").children(tool.inputJson))
                    )
                )
            )
        })
      )
  )
}

const renderLiveMessage = (
  h: Html.H<typeof LiveChatMessage.Type>,
  msg: ChatMessage,
  previousUserPrompt: string | null,
  findMatch: boolean,
  model: typeof LiveChatModel.Type
) => {
  if (msg.role === "user") {
    const chips = msg.contextChips ?? []
    return h.article
      .key(msg.id)
      .class("oa-exp-turn")
      .attr("data-role", "user")
      .attr("data-find-match", findMatch ? "true" : undefined)
      .children(
        chips.length > 0
          ? h.div.class("oa-exp-chips").children(
              ...chips.map((chip, cIdx) =>
                h.span
                  .key(`${msg.id}-chip-${cIdx}`)
                  .class("oa-exp-chip")
                  .children(
                    Icon(h, { name: "paperclip", size: 14 }),
                    h.span.children(chip.label || basenameOf(chip.detail ?? ""))
                  )
              )
            )
          : null,
        h.div.class("oa-exp-user-bubble").children(msg.text),
        h.div.class("oa-exp-user-meta").children(
          h.span.class("oa-exp-icon-btn").children(
            UiTooltip(h).children(
              UiTooltipTrigger(h).children(
                UiButton(h)
                  .on("action", () =>
                    LiveChatMessage.CopiedText({ label: "message", text: msg.text })
                  )
                  .children(
                    h.button
                      .attr("type", "button")
                      .attr("aria-label", "Copy user message")
                      .children(Icon(h, { name: "copy", size: 14 }))
                  )
              ),
              UiTooltipContent(h).children("Copy")
            )
          )
        )
      )
  }

  const reasoning = extractReasoning(msg)
  const reasoningOpen = model.openReasoningIds.includes(msg.id)
  const reasoningLabel =
    msg.streaming && msg.text.trim().length === 0
      ? "Thinking..."
      : msg.durationMs && msg.durationMs > 0
        ? `Thought for ${(msg.durationMs / 1000).toFixed(1)}s`
        : "Thought"
  const segments = parseMessageSegments(msg.text)
  const turnInfo = formatTurnInfoText({
    providerLabel: msg.providerLabel,
    modelLabel: msg.model,
    stats: msg.stats ?? null,
    ending: msg.ending
  })

  return h.article
    .key(msg.id)
    .class("oa-exp-turn")
    .attr("data-role", "assistant")
    .attr("data-find-match", findMatch ? "true" : undefined)
    .children(
      reasoning.length > 0
        ? UiCollapsible(h)
            .class("oa-exp-reasoning")
            .open(reasoningOpen)
            .on("openchange", ({ value }) =>
              LiveChatMessage.ToggledReasoning({ msgId: msg.id, open: value })
            )
            .children(
              UiCollapsibleTrigger(h).children(
                h.button
                  .attr("type", "button")
                  .attr("aria-expanded", `${reasoningOpen}`)
                  .children(
                    Icon(h, { name: "brain", size: 14 }),
                    h.span.children(reasoningLabel),
                    Icon(h, { name: "chevron-down", size: 14 })
                  )
              ),
              UiCollapsiblePanel(h)
                .attr("hidden", reasoningOpen ? undefined : "")
                .children(reasoning)
            )
        : null,
      renderLiveTools(h, msg, model),
      segments.length > 0
        ? h.div.class("oa-exp-assistant-body").children(
            ...segments.flatMap((seg, idx): Array<UiSlot<typeof LiveChatMessage.Type>> =>
              seg.kind === "code"
                ? [
                    h.div
                      .key(`${msg.id}-code-${idx}`)
                      .class("oa-exp-code-card")
                      .children(
                        h.div.class("oa-exp-code-header").children(
                          h.span.class("oa-exp-code-filename").children(
                            Icon(h, { name: "code", size: 14 }),
                            h.code.children(seg.lang || "code")
                          ),
                          h.span.class("oa-exp-icon-btn").children(
                            UiButton(h)
                              .on("action", () =>
                                LiveChatMessage.CopiedText({ label: "code", text: seg.content })
                              )
                              .children(
                                h.button
                                  .attr("type", "button")
                                  .attr("aria-label", "Copy code snippet")
                                  .children(Icon(h, { name: "copy", size: 14 }))
                              )
                          )
                        ),
                        h.pre.class("oa-exp-code-pre").children(seg.content)
                      )
                  ]
                : renderMarkdownBlocks(h, `${msg.id}-seg-${idx}`, seg.content)
            )
          )
        : msg.streaming
          ? h.div.class("oa-exp-streaming-hint").children("Working...")
          : null,
      !msg.streaming && (msg.text.trim().length > 0 || turnInfo)
        ? h.div.class("oa-exp-turn-footer").children(
            UiToolbar(h)
              .attr("aria-label", "Message actions")
              .children(
                UiToolbarButton(h).children(
                  h.span.class("oa-exp-icon-btn").children(
                    UiButton(h)
                      .on("action", () =>
                        LiveChatMessage.CopiedText({ label: "response", text: msg.text })
                      )
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-label", "Copy response")
                          .children(Icon(h, { name: "copy", size: 14 }))
                      )
                  )
                ),
                previousUserPrompt
                  ? UiToolbarButton(h).children(
                      h.span.class("oa-exp-icon-btn").children(
                        UiButton(h)
                          .on("action", () =>
                            LiveChatMessage.SubmittedSuggestion({ text: previousUserPrompt })
                          )
                          .children(
                            h.button
                              .attr("type", "button")
                              .attr("aria-label", "Retry prompt")
                              .children(Icon(h, { name: "refresh", size: 14 }))
                          )
                      )
                    )
                  : null
              ),
            turnInfo ? h.span.class("oa-exp-turn-stats").children(turnInfo) : null
          )
        : null
    )
}

export const ExperimentalLiveChat = Html.component({
  name: "ExperimentalLiveChat",
  props: ExperimentalLiveChatProps,
  model: LiveChatModel,
  message: LiveChatMessage,
  events: ExperimentalLiveChatEvents
}).make({
  init: () => ({
    draft: "",
    attachedFiles: [],
    sidebarSearch: "",
    findOpen: false,
    findQuery: "",
    todosOpen: true,
    historyIndex: -1,
    openReasoningIds: [],
    openToolsByMsg: {},
    toolTabById: {}
  }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value, historyIndex: -1 }),
    RecalledPreviousPrompt: ($) => {
      if ($.model.draft.trim().length > 0 && $.model.historyIndex === -1) return $.model
      const history = $.props.promptHistory
      if (history.length === 0) return $.model
      const nextIdx = Math.min($.model.historyIndex + 1, history.length - 1)
      const recalled = history[history.length - 1 - nextIdx]
      if (!recalled) return $.model
      return $.evolve({ draft: recalled, historyIndex: nextIdx })
    },
    SubmittedDraft: ($) => {
      const text = $.model.draft.trim()
      if (text.length === 0) return $.model
      if (text === "/clear") {
        return $.evolve({ draft: "", attachedFiles: [], historyIndex: -1 }).emit(
          ExperimentalLiveChatEvents.RequestedNewChat()
        )
      }
      if (text === "/plan" || text === "/build" || text === "/ask") {
        const nextMode = text.slice(1) as "plan" | "build" | "ask"
        return $.evolve({ draft: "", historyIndex: -1 }).emit(
          ExperimentalLiveChatEvents.ChangedMode({ mode: nextMode })
        )
      }
      const files = [...$.model.attachedFiles]
      return $.evolve({ draft: "", attachedFiles: [], historyIndex: -1 }).emit(
        ExperimentalLiveChatEvents.SubmittedPrompt({ text, attachedFiles: files })
      )
    },
    SubmittedSuggestion: ($, { text }) =>
      $.emit(ExperimentalLiveChatEvents.SubmittedPrompt({ text, attachedFiles: [] })),
    AttachedFile: ($, { path }) =>
      $.model.attachedFiles.includes(path)
        ? $.model
        : $.evolve({ attachedFiles: [...$.model.attachedFiles, path] }),
    RemovedAttachedFile: ($, { path }) =>
      $.evolve({ attachedFiles: $.model.attachedFiles.filter((f) => f !== path) }),
    UpdatedSidebarSearch: ($, { value }) => $.evolve({ sidebarSearch: value }),
    ToggledFind: ($) =>
      $.evolve({
        findOpen: !$.model.findOpen,
        ...($.model.findOpen ? { findQuery: "" } : {})
      }),
    UpdatedFindQuery: ($, { value }) => $.evolve({ findQuery: value }),
    ToggledTodos: ($, { open }) => $.evolve({ todosOpen: open }),
    ClickedStop: ($) => $.emit(ExperimentalLiveChatEvents.StoppedRun()),
    SelectedModel: ($, { modelId }) => {
      const picked = $.props.modelOptions.find(
        (opt) => opt.value === modelId || opt.modelId === modelId
      )
      return $.emit(
        ExperimentalLiveChatEvents.ChangedModel({
          modelId: picked?.modelId ?? modelId,
          ...(picked?.providerAccountId !== undefined
            ? { providerAccountId: picked.providerAccountId }
            : {}),
          ...(picked?.harness !== undefined ? { harness: picked.harness } : {}),
          ...(picked?.runtimeId !== undefined ? { runtimeId: picked.runtimeId } : {}),
          ...(picked?.runtimeKind !== undefined ? { runtimeKind: picked.runtimeKind } : {}),
          ...(picked?.runtimeLabel !== undefined ? { runtimeLabel: picked.runtimeLabel } : {})
        })
      )
    },
    SelectedMode: ($, { mode }) => $.emit(ExperimentalLiveChatEvents.ChangedMode({ mode })),
    ToggledThinking: ($, { pressed }) =>
      $.emit(ExperimentalLiveChatEvents.ToggledThinking({ pressed })),
    ClickedToggleGated: ($) => $.emit(ExperimentalLiveChatEvents.ToggledGated()),
    ClickedToggleSidebar: ($) => $.emit(ExperimentalLiveChatEvents.ToggledSidebar()),
    ClickedConversation: ($, { id }) =>
      $.emit(ExperimentalLiveChatEvents.SelectedConversation({ id })),
    ClickedNewChat: ($) =>
      $.evolve({ draft: "", attachedFiles: [] }).emit(
        ExperimentalLiveChatEvents.RequestedNewChat()
      ),
    ClickedEnvironments: ($) =>
      $.emit(ExperimentalLiveChatEvents.RequestedOpenEnvironments()),
    ClickedSettings: ($) => $.emit(ExperimentalLiveChatEvents.RequestedOpenSettings()),
    ClickedSignOut: ($) => $.emit(ExperimentalLiveChatEvents.RequestedSignOut()),
    ClickedPermit: ($, { ticket, answer, option }) =>
      $.emit(
        ExperimentalLiveChatEvents.ResolvedPermit({
          ticket,
          answer,
          ...(option !== undefined ? { option } : {})
        })
      ),
    ToggledReasoning: ($, { msgId, open }) =>
      $.evolve({
        openReasoningIds: open
          ? [...$.model.openReasoningIds.filter((id) => id !== msgId), msgId]
          : $.model.openReasoningIds.filter((id) => id !== msgId)
      }),
    ChangedOpenTools: ($, { msgId, ids }) =>
      $.evolve({
        openToolsByMsg: {
          ...$.model.openToolsByMsg,
          [msgId]: [...ids]
        }
      }),
    ChangedToolTab: ($, { toolKey, tab }) =>
      $.evolve({
        toolTabById: {
          ...$.model.toolTabById,
          [toolKey]: tab
        }
      }),
    CopiedText: ($, { label, text }) => $.run(CopyLiveTextCommand.make({ label, text }))
  },
  view: (h, model) => {
    const props = h.props
    const canSend = model.draft.trim().length > 0
    const isEmpty = props.messages.length === 0 && props.pendingPromptText === null
    const selectedOption =
      props.modelOptions.find((opt) => opt.value === props.modelId) ??
      props.modelOptions.find((opt) => opt.modelId === props.modelId)
    const selectedModelValue = selectedOption?.value ?? props.modelId
    const selectedModelLabel = selectedOption?.label ?? props.modelId

    const groupedProviders: Array<{
      readonly provider: string
      readonly items: Array<ExperimentalModelOption>
    }> = []
    for (const opt of props.modelOptions) {
      const existing = groupedProviders.find((g) => g.provider === opt.provider)
      if (existing) {
        existing.items.push(opt)
      } else {
        groupedProviders.push({ provider: opt.provider, items: [opt] })
      }
    }

    const searchNeedle = model.sidebarSearch.trim().toLowerCase()
    const visibleConversations =
      searchNeedle.length === 0
        ? props.conversations
        : props.conversations.filter(
            (c) =>
              c.title.toLowerCase().includes(searchNeedle) ||
              (c.workspace ?? "").toLowerCase().includes(searchNeedle)
          )

    const findNeedle = model.findOpen ? model.findQuery.trim().toLowerCase() : ""
    const matchingMsgIds = new Set(
      findNeedle.length > 0
        ? props.messages
            .filter(
              (m) =>
                m.text.toLowerCase().includes(findNeedle) ||
                m.thinking.toLowerCase().includes(findNeedle)
            )
            .map((m) => m.id)
        : []
    )

    const completedTodos = props.todos.filter((t) => t.status === "completed").length
    const attachableFiles = props.mentionFiles
      .filter((f) => !model.attachedFiles.includes(f))
      .slice(0, 12)

    let lastUserText: string | null = null
    const renderedMessages = props.messages.map((msg) => {
      if (msg.role === "user") {
        lastUserText = msg.text
        return renderLiveMessage(h, msg, null, matchingMsgIds.has(msg.id), model)
      }
      return renderLiveMessage(h, msg, lastUserText, matchingMsgIds.has(msg.id), model)
    })

    return h.div
      .attr("data-experimental-chat", "true")
      .children(
        UiOverlayHost(h),
        h.div.class("oa-exp-shell").children(
          props.sidebarOpen
            ? h.aside
                .class("oa-exp-sidebar")
                .attr("aria-label", "Conversations")
                .children(
                  h.div.class("oa-exp-sidebar-top").children(
                    h.div.class("oa-exp-sidebar-new").children(
                      UiButton(h)
                        .on("action", () => LiveChatMessage.ClickedNewChat())
                        .children(
                          h.button
                            .attr("type", "button")
                            .children(Icon(h, { name: "plus", size: 14 }), "New chat")
                        )
                    ),
                    h.div.class("oa-exp-search-input").children(
                      UiInput(h)
                        .value(model.sidebarSearch)
                        .on("valuechange", ({ value }) =>
                          LiveChatMessage.UpdatedSidebarSearch({ value })
                        )
                        .children(
                          h.input
                            .attr("type", "search")
                            .attr("aria-label", "Search conversations")
                            .attr("placeholder", "Search threads...")
                            .value(model.sidebarSearch)
                            .on("input", ({ value }) =>
                              LiveChatMessage.UpdatedSidebarSearch({ value })
                            )
                        )
                    )
                  ),
                  h.nav
                    .class("oa-exp-sidebar-list")
                    .attr("aria-label", "Recent threads")
                    .children(
                      ...visibleConversations.map((conv) => {
                        const isActive = conv.id === props.sessionId
                        return h.div
                          .key(conv.id)
                          .class("oa-exp-conv-item")
                          .attr("data-active", isActive ? "true" : undefined)
                          .children(
                            UiButton(h)
                              .on("action", () =>
                                LiveChatMessage.ClickedConversation({ id: conv.id })
                              )
                              .children(
                                h.button.attr("type", "button").children(
                                  h.span.class("oa-exp-conv-title").children(conv.title),
                                  isActive && props.running
                                    ? h.span
                                        .class("oa-exp-tool-dot")
                                        .attr("data-status", "running")
                                        .attr("aria-hidden", "true")
                                    : null
                                )
                              )
                          )
                      })
                    ),
                  h.div.class("oa-exp-sidebar-footer").children(
                    props.signedIn || props.creditsBadge
                      ? h.div.class("oa-exp-account-row").children(
                          h.span
                            .class("oa-exp-account-email")
                            .children(props.userLabel || "Local session"),
                          props.creditsBadge
                            ? h.span.class("oa-exp-pill").children(props.creditsBadge)
                            : null
                        )
                      : null,
                    h.div.class("oa-exp-sidebar-footer-actions").children(
                      h.span.class("oa-exp-ghost-btn").children(
                        UiButton(h)
                          .on("action", () => LiveChatMessage.ClickedSettings())
                          .children(
                            h.button
                              .attr("type", "button")
                              .children(Icon(h, { name: "settings", size: 14 }), "Settings")
                          )
                      ),
                      props.signedIn
                        ? h.span.class("oa-exp-icon-btn").children(
                            UiButton(h)
                              .on("action", () => LiveChatMessage.ClickedSignOut())
                              .children(
                                h.button
                                  .attr("type", "button")
                                  .attr("aria-label", "Sign out")
                                  .children(Icon(h, { name: "log-out", size: 14 }))
                              )
                          )
                        : null
                    )
                  )
                )
            : null,
          h.div.class("oa-exp-main").children(
            h.header.class("oa-exp-header").children(
              h.div.class("oa-exp-header-left").children(
                h.span.class("oa-exp-icon-btn").children(
                  UiButton(h)
                    .on("action", () => LiveChatMessage.ClickedToggleSidebar())
                    .children(
                      h.button
                        .attr("type", "button")
                        .attr("aria-label", props.sidebarOpen ? "Hide sidebar" : "Show sidebar")
                        .children(Icon(h, { name: "panel-left", size: 16 }))
                    )
                ),
                h.h1.class("oa-exp-title").children(props.sessionTitle || "New chat"),
                h.span.class("oa-exp-ghost-btn").children(
                  UiButton(h)
                    .on("action", () => LiveChatMessage.ClickedEnvironments())
                    .children(
                      h.button
                        .attr("type", "button")
                        .children(Icon(h, { name: "folder", size: 14 }), props.envName)
                    )
                ),
                props.running && props.phaseLabel
                  ? h.span.class("oa-exp-pill").children(props.phaseLabel)
                  : null
              ),
              h.div.class("oa-exp-header-actions").children(
                UiSegmentedControl(h)
                  .attr("aria-label", "Agent mode")
                  .value(props.mode)
                  .on("valuechange", ({ value }) =>
                    value === "build" || value === "plan" || value === "ask"
                      ? LiveChatMessage.SelectedMode({ mode: value })
                      : undefined
                  )
                  .children(
                    UiSegmentedControlIndicator(h),
                    UiSegmentedControlItem(h).attr("value", "build").children("Build"),
                    UiSegmentedControlItem(h).attr("value", "plan").children("Plan"),
                    UiSegmentedControlItem(h).attr("value", "ask").children("Ask")
                  ),
                h.span.class("oa-exp-icon-btn").children(
                  UiButton(h)
                    .on("action", () => LiveChatMessage.ToggledFind())
                    .children(
                      h.button
                        .attr("type", "button")
                        .attr("aria-label", "Find in conversation")
                        .children(Icon(h, { name: "search", size: 14 }))
                    )
                ),
                props.fullChatCopyText.length > 0
                  ? h.span.class("oa-exp-icon-btn").children(
                      UiButton(h)
                        .on("action", () =>
                          LiveChatMessage.CopiedText({
                            label: "transcript",
                            text: props.fullChatCopyText
                          })
                        )
                        .children(
                          h.button
                            .attr("type", "button")
                            .attr("aria-label", "Copy transcript")
                            .children(Icon(h, { name: "copy", size: 14 }))
                        )
                    )
                  : null,
                h.span.class("oa-exp-ghost-btn").children(
                  UiButton(h)
                    .on("action", () => LiveChatMessage.ClickedNewChat())
                    .children(h.button.attr("type", "button").children("New chat"))
                )
              )
            ),
            model.findOpen
              ? h.div.class("oa-exp-find-bar").children(
                  h.div.class("oa-exp-search-input").children(
                    UiInput(h)
                      .value(model.findQuery)
                      .on("valuechange", ({ value }) =>
                        LiveChatMessage.UpdatedFindQuery({ value })
                      )
                      .children(
                        h.input
                          .attr("type", "search")
                          .attr("aria-label", "Find in thread")
                          .attr("placeholder", "Find in thread...")
                          .value(model.findQuery)
                          .on("input", ({ value }) =>
                            LiveChatMessage.UpdatedFindQuery({ value })
                          )
                      )
                  ),
                  h.span
                    .class("oa-exp-find-count")
                    .children(
                      findNeedle.length > 0 ? `${matchingMsgIds.size} matches` : "Type to search"
                    ),
                  h.span.class("oa-exp-icon-btn").children(
                    UiButton(h)
                      .on("action", () => LiveChatMessage.ToggledFind())
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-label", "Close find bar")
                          .children(Icon(h, { name: "x", size: 14 }))
                      )
                  )
                )
              : null,
            h.main
              .class("oa-exp-thread")
              .attr("aria-label", "Conversation")
              .children(
                isEmpty
                  ? h.div.class("oa-exp-empty").children(
                      h.h2.class("oa-exp-empty-title").children("What should we build?"),
                      h.p.class("oa-exp-empty-sub").children(props.envName),
                      h.div.class("oa-exp-suggestions").children(
                        ...STARTER_SUGGESTIONS.map((item) =>
                          h.div
                            .key(item.title)
                            .class("oa-exp-suggestion-btn")
                            .children(
                              UiButton(h)
                                .on("action", () =>
                                  LiveChatMessage.SubmittedSuggestion({ text: item.prompt })
                                )
                                .children(
                                  h.button.attr("type", "button").children(
                                    h.span.class("oa-exp-suggestion-title").children(item.title),
                                    h.span.class("oa-exp-suggestion-sub").children(item.sub)
                                  )
                                )
                            )
                        )
                      )
                    )
                  : h.div.class("oa-exp-thread-inner").children(
                      ...renderedMessages,
                      props.pendingPromptText !== null
                        ? h.article
                            .key("pending-user-prompt")
                            .class("oa-exp-turn")
                            .attr("data-role", "user")
                            .children(
                              h.div.class("oa-exp-user-bubble").children(props.pendingPromptText)
                            )
                        : null,
                      props.pendingPermit !== null
                        ? h.div.class("oa-exp-permit").children(
                            h.div.class("oa-exp-permit-title").children(
                              props.pendingPermit.title || "Approval required"
                            ),
                            props.pendingPermit.command
                              ? h.pre
                                  .class("oa-exp-tool-pre")
                                  .children(props.pendingPermit.command)
                              : null,
                            h.div.class("oa-exp-permit-actions").children(
                              ...(props.pendingPermit.options.length > 0
                                ? props.pendingPermit.options.map((opt) =>
                                    h.span
                                      .key(opt)
                                      .class("oa-exp-primary-btn")
                                      .children(
                                        UiButton(h)
                                          .on("action", () =>
                                            LiveChatMessage.ClickedPermit({
                                              ticket: props.pendingPermit!.ticket,
                                              answer: true,
                                              option: opt
                                            })
                                          )
                                          .children(
                                            h.button.attr("type", "button").children(opt)
                                          )
                                      )
                                  )
                                : [
                                    h.span.class("oa-exp-primary-btn").children(
                                      UiButton(h)
                                        .on("action", () =>
                                          LiveChatMessage.ClickedPermit({
                                            ticket: props.pendingPermit!.ticket,
                                            answer: true
                                          })
                                        )
                                        .children(
                                          h.button.attr("type", "button").children("Approve")
                                        )
                                    ),
                                    h.span.class("oa-exp-ghost-btn").children(
                                      UiButton(h)
                                        .on("action", () =>
                                          LiveChatMessage.ClickedPermit({
                                            ticket: props.pendingPermit!.ticket,
                                            answer: false
                                          })
                                        )
                                        .children(h.button.attr("type", "button").children("Deny"))
                                    )
                                  ])
                            )
                          )
                        : null
                    )
              ),
            h.footer.class("oa-exp-composer-dock").children(
              props.todos.length > 0
                ? UiCollapsible(h)
                    .class("oa-exp-todos")
                    .open(model.todosOpen)
                    .on("openchange", ({ value }) => LiveChatMessage.ToggledTodos({ open: value }))
                    .children(
                      UiCollapsibleTrigger(h).children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-expanded", `${model.todosOpen}`)
                          .children(
                            h.span.children(`Tasks (${completedTodos}/${props.todos.length})`),
                            Icon(h, { name: "chevron-down", size: 14 })
                          )
                      ),
                      UiCollapsiblePanel(h)
                        .attr("hidden", model.todosOpen ? undefined : "")
                        .children(
                          ...props.todos.map((todo) =>
                            h.div
                              .key(todo.id)
                              .class("oa-exp-todo-row")
                              .attr("data-status", todo.status)
                              .children(
                                Icon(h, {
                                  name:
                                    todo.status === "completed"
                                      ? "check-circle"
                                      : todo.status === "in_progress"
                                        ? "loader"
                                        : "circle",
                                  size: 14
                                }),
                                h.span.children(todo.content)
                              )
                          )
                        )
                    )
                : null,
              props.showZeroCreditsBanner
                ? h.div
                    .class("oa-exp-error")
                    .children("Out of USD credits — add credits in Settings or use local Agent Q.")
                : null,
              props.lastError ? h.div.class("oa-exp-error").children(props.lastError) : null,
              h.div.class("oa-exp-composer-card").children(
                model.attachedFiles.length > 0
                  ? h.div.class("oa-exp-chips").children(
                      ...model.attachedFiles.map((file) =>
                        h.span
                          .key(file)
                          .class("oa-exp-chip")
                          .children(
                            Icon(h, { name: "paperclip", size: 14 }),
                            h.span.children(basenameOf(file)),
                            UiButton(h)
                              .on("action", () =>
                                LiveChatMessage.RemovedAttachedFile({ path: file })
                              )
                              .children(
                                h.button
                                  .attr("type", "button")
                                  .attr("aria-label", `Remove ${file}`)
                                  .children(Icon(h, { name: "x", size: 14 }))
                              )
                          )
                      )
                    )
                  : null,
                h.div.class("oa-exp-composer-input").children(
                  UiTextarea(h)
                    .autoResize(true)
                    .value(model.draft)
                    .on("valuechange", ({ value }) => LiveChatMessage.UpdatedDraft({ value }))
                    .children(
                      h.textarea
                        .attr("aria-label", "Message")
                        .attr("rows", "2")
                        .attr(
                          "placeholder",
                          props.running ? "Send a follow-up or steer..." : "Ask anything..."
                        )
                        .value(model.draft)
                        .on("input", ({ value }) => LiveChatMessage.UpdatedDraft({ value }))
                        .on(
                          "keydown",
                          (ev) => {
                            if (ev.key === "Enter" && !ev.shift && !ev.meta && !ev.ctrl) {
                              return LiveChatMessage.SubmittedDraft()
                            }
                            if (ev.key === "ArrowUp" && !ev.shift && !ev.meta && !ev.ctrl) {
                              if (model.draft.trim().length === 0 || model.historyIndex >= 0) {
                                return LiveChatMessage.RecalledPreviousPrompt()
                              }
                            }
                            return undefined
                          },
                          { preventDefault: true }
                        )
                    )
                ),
                h.div.class("oa-exp-composer-bar").children(
                  UiToolbar(h)
                    .attr("aria-label", "Composer controls")
                    .children(
                      attachableFiles.length > 0
                        ? UiMenu(h)
                            .on("action", ({ value }) =>
                              LiveChatMessage.AttachedFile({ path: value })
                            )
                            .children(
                              UiMenuTrigger(h).children(
                                h.span.class("oa-exp-icon-btn").children(
                                  h.button
                                    .attr("type", "button")
                                    .attr("aria-label", "Attach workspace file")
                                    .children(Icon(h, { name: "plus", size: 16 }))
                                )
                              ),
                              UiMenuContent(h).children(
                                ...attachableFiles.map((file) =>
                                  UiMenuItem(h).key(file).attr("value", file).children(file)
                                )
                              )
                            )
                        : null,
                      UiSelect(h)
                        .value(selectedModelValue)
                        .on("valuechange", ({ value }) =>
                          value ? LiveChatMessage.SelectedModel({ modelId: value }) : undefined
                        )
                        .children(
                          UiSelectTrigger(h).children(
                            h.button
                              .attr("type", "button")
                              .attr("aria-label", "Model")
                              .children(
                                UiSelectValue(h).children(selectedModelLabel),
                                Icon(h, { name: "chevron-down", size: 14 })
                              )
                          ),
                          UiSelectContent(h).children(
                            ...groupedProviders.map((group) =>
                              UiSelectGroup(h)
                                .key(group.provider)
                                .children(
                                  UiSelectGroupLabel(h).children(group.provider),
                                  ...group.items.map((opt) =>
                                    UiSelectItem(h)
                                      .key(opt.value)
                                      .attr("value", opt.value)
                                      .attr("disabled", opt.disabled ? "" : undefined)
                                      .children(
                                        h.span.class("oa-exp-model-item").children(
                                          h.span.children(opt.label),
                                          opt.badge
                                            ? h.span
                                                .class("oa-exp-model-badge")
                                                .children(opt.badge)
                                            : null
                                        ),
                                        UiSelectItemIndicator(h).children(
                                          Icon(h, { name: "check", size: 14 })
                                        )
                                      )
                                  )
                                )
                            )
                          )
                        ),
                      UiToggle(h)
                        .pressed(props.thinking)
                        .on("pressedchange", ({ value }) =>
                          LiveChatMessage.ToggledThinking({ pressed: value })
                        )
                        .children(
                          h.button
                            .attr("type", "button")
                            .children(Icon(h, { name: "sparkles", size: 14 }), "Think")
                        ),
                      UiToggle(h)
                        .pressed(props.gated)
                        .on("pressedchange", () => LiveChatMessage.ClickedToggleGated())
                        .children(
                          h.button
                            .attr("type", "button")
                            .children(Icon(h, { name: "shield", size: 14 }), "Gate")
                        ),
                      props.contextPct > 0
                        ? h.span
                            .class("oa-exp-ctx-pct")
                            .children(`${Math.round(props.contextPct)}% ctx`)
                        : null
                    ),
                  h.div.class("oa-exp-send-btn").children(
                    props.running && !canSend
                      ? UiButton(h)
                          .on("action", () => LiveChatMessage.ClickedStop())
                          .children(
                            h.button
                              .attr("type", "button")
                              .attr("aria-label", "Stop generating")
                              .children(Icon(h, { name: "stop", size: 14 }))
                          )
                      : UiButton(h)
                          .disabled(!canSend)
                          .on("action", () => LiveChatMessage.SubmittedDraft())
                          .children(
                            h.button
                              .attr("type", "button")
                              .attr("aria-label", "Send message")
                              .children(Icon(h, { name: "arrow-up", size: 16 }))
                          )
                  )
                )
              )
            )
          )
        )
      )
  }
})
