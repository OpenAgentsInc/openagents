import { toast } from "@ui-sdk/web"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import { ChatMessage, PendingPermit } from "@openagentsinc/shared/wire.ts"
import { formatTurnInfoText } from "../ai/Message.ts"
import { Icon, type IconName } from "../Icon.ts"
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

export const ExperimentalLiveChatProps = Schema.Struct({
  sessionId: Schema.String,
  sessionTitle: Schema.String,
  envName: Schema.String,
  messages: Schema.Array(ChatMessage),
  pendingPromptText: Schema.NullOr(Schema.String),
  running: Schema.Boolean,
  phaseLabel: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  modelId: Schema.String,
  modelOptions: Schema.Array(ExperimentalModelOption),
  mode: Schema.Literals(["build", "plan", "ask"]),
  thinking: Schema.Boolean,
  pendingPermit: Schema.NullOr(PendingPermit)
})
export type ExperimentalLiveChatProps = typeof ExperimentalLiveChatProps.Type

export const ExperimentalLiveChatEvents = UiSchema.TaggedEnum({
  SubmittedPrompt: { text: Schema.String },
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
  RequestedNewChat: {},
  ResolvedPermit: { ticket: Schema.Number, answer: Schema.Boolean }
})

const LiveChatModel = Schema.Struct({
  draft: Schema.String,
  openReasoningIds: Schema.Array(Schema.String),
  openToolsByMsg: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  toolTabById: Schema.Record(Schema.String, Schema.Literals(["output", "input"]))
})

const LiveChatMessage = UiSchema.TaggedEnum({
  UpdatedDraft: { value: Schema.String },
  SubmittedDraft: {},
  ClickedStop: {},
  SelectedModel: { modelId: Schema.String },
  SelectedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ToggledThinking: { pressed: Schema.Boolean },
  ClickedNewChat: {},
  ClickedPermit: { ticket: Schema.Number, answer: Schema.Boolean },
  ToggledReasoning: { msgId: Schema.String, open: Schema.Boolean },
  ChangedOpenTools: { msgId: Schema.String, ids: Schema.Array(Schema.String) },
  ChangedToolTab: { toolKey: Schema.String, tab: Schema.Literals(["output", "input"]) },
  CopiedText: { label: Schema.String, text: Schema.String }
})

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
  model: typeof LiveChatModel.Type
) => {
  if (msg.role === "user") {
    return h.article
      .key(msg.id)
      .class("oa-exp-turn")
      .attr("data-role", "user")
      .children(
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
            ...segments.map((seg, idx) =>
              seg.kind === "code"
                ? h.div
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
                : h.p
                    .key(`${msg.id}-text-${idx}`)
                    .class("oa-exp-prose")
                    .children(seg.content)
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
                )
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
    openReasoningIds: [],
    openToolsByMsg: {},
    toolTabById: {}
  }),
  update: {
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    SubmittedDraft: ($) => {
      const text = $.model.draft.trim()
      if (text.length === 0) return $.model
      return $.evolve({ draft: "" }).emit(ExperimentalLiveChatEvents.SubmittedPrompt({ text }))
    },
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
    ClickedNewChat: ($) =>
      $.evolve({ draft: "" }).emit(ExperimentalLiveChatEvents.RequestedNewChat()),
    ClickedPermit: ($, { ticket, answer }) =>
      $.emit(ExperimentalLiveChatEvents.ResolvedPermit({ ticket, answer })),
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

    return h.div
      .attr("data-experimental-chat", "true")
      .children(
        UiOverlayHost(h),
        h.header.class("oa-exp-header").children(
          h.div.class("oa-exp-header-left").children(
            h.h1.class("oa-exp-title").children(props.sessionTitle || "Experimental"),
            h.span.class("oa-exp-pill").children(props.envName),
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
            h.span.class("oa-exp-ghost-btn").children(
              UiButton(h)
                .on("action", () => LiveChatMessage.ClickedNewChat())
                .children(h.button.attr("type", "button").children("New chat"))
            )
          )
        ),
        h.main
          .class("oa-exp-thread")
          .attr("aria-label", "Conversation")
          .children(
            isEmpty
              ? h.div.class("oa-exp-empty").children(
                  h.h2.class("oa-exp-empty-title").children("What should we build?"),
                  h.p.class("oa-exp-empty-sub").children("Live OpenAgents session on @ui-sdk/web")
                )
              : h.div.class("oa-exp-thread-inner").children(
                  ...props.messages.map((msg) => renderLiveMessage(h, msg, model)),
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
                          h.span.class("oa-exp-primary-btn").children(
                            UiButton(h)
                              .on("action", () =>
                                LiveChatMessage.ClickedPermit({
                                  ticket: props.pendingPermit!.ticket,
                                  answer: true
                                })
                              )
                              .children(h.button.attr("type", "button").children("Approve"))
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
                        )
                      )
                    : null
                )
          ),
        h.footer.class("oa-exp-composer-dock").children(
          props.lastError
            ? h.div.class("oa-exp-error").children(props.lastError)
            : null,
          h.div.class("oa-exp-composer-card").children(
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
                                        ? h.span.class("oa-exp-model-badge").children(opt.badge)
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
                    )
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
  }
})
