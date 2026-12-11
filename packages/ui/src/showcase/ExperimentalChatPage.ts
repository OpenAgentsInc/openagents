import { toast } from "@ui-sdk/web"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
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

const ToolStatus = Schema.Literals(["running", "done", "error"])

const ToolCallRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  verb: Schema.String,
  target: Schema.String,
  status: ToolStatus,
  durationMs: Schema.Number,
  inputJson: Schema.String,
  output: Schema.String,
  activeTab: Schema.Literals(["output", "input"])
})
type ToolCallRecord = typeof ToolCallRecord.Type

const TurnRecord = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  codeSnippet: Schema.NullOr(
    Schema.Struct({
      filename: Schema.String,
      code: Schema.String
    })
  ),
  timestamp: Schema.String,
  reasoning: Schema.NullOr(
    Schema.Struct({
      durationLabel: Schema.String,
      body: Schema.String,
      open: Schema.Boolean
    })
  ),
  tools: Schema.Array(ToolCallRecord),
  openToolIds: Schema.Array(Schema.String),
  model: Schema.NullOr(Schema.String),
  stats: Schema.NullOr(Schema.String),
  feedback: Schema.NullOr(Schema.Literals(["up", "down"]))
})
type TurnRecord = typeof TurnRecord.Type

const ExperimentalModel = Schema.Struct({
  mode: Schema.Literals(["build", "plan", "ask"]),
  modelId: Schema.String,
  thinking: Schema.Boolean,
  webSearch: Schema.Boolean,
  draft: Schema.String,
  contextFiles: Schema.Array(Schema.String),
  turns: Schema.Array(TurnRecord),
  streamingTurnId: Schema.NullOr(Schema.String),
  nextTurnNumber: Schema.Number
})
type ExperimentalModel = typeof ExperimentalModel.Type

const ExperimentalMessage = UiSchema.TaggedEnum({
  ChangedMode: { mode: Schema.Literals(["build", "plan", "ask"]) },
  ChangedModel: { modelId: Schema.String },
  ToggledThinking: { pressed: Schema.Boolean },
  ToggledWebSearch: { pressed: Schema.Boolean },
  UpdatedDraft: { value: Schema.String },
  AddedContextFile: {},
  RemovedContextFile: { path: Schema.String },
  SubmittedPrompt: {},
  StoppedStream: {},
  CompletedSimulatedTurn: { turnId: Schema.String },
  ToggledReasoning: { turnId: Schema.String, open: Schema.Boolean },
  ChangedOpenTools: { turnId: Schema.String, ids: Schema.Array(Schema.String) },
  ChangedToolTab: {
    turnId: Schema.String,
    toolId: Schema.String,
    tab: Schema.Literals(["output", "input"])
  },
  CopiedText: { label: Schema.String, text: Schema.String },
  RetriedTurn: { turnId: Schema.String },
  SetFeedback: {
    turnId: Schema.String,
    kind: Schema.Literals(["up", "down"]),
    pressed: Schema.Boolean
  },
  ResetThread: {}
})

const MODEL_OPTIONS = [
  { value: "agent-q", label: "Agent Q" },
  { value: "claude-opus-4-6", label: "Claude Opus 4.6" },
  { value: "gemini-4-pro", label: "Gemini 4 Pro" },
  { value: "gpt-5-4", label: "GPT-5.4" }
] as const

const SAMPLE_CONTEXT_FILES = [
  "apps/web/src/styles.css",
  "packages/ui/src/ai/OAComposer.ts",
  "packages/ui/src/ai/Tool.ts",
  "packages/ui/src/ai/Message.ts"
] as const

const INITIAL_TURNS: ReadonlyArray<TurnRecord> = [
  {
    id: "turn-1",
    role: "user",
    text: "Rebuild the chat input box, message turns, and expandable tool calls with ui-sdk.",
    codeSnippet: null,
    timestamp: "10:14 PM",
    reasoning: null,
    tools: [],
    openToolIds: [],
    model: null,
    stats: null,
    feedback: null
  },
  {
    id: "turn-2",
    role: "assistant",
    text: "Rebuilt the chat surface with @ui-sdk/web primitives and Effect UI. Keyboard navigation, popups, and ARIA states come from @ui-sdk/core while every surface uses the Darklit token ladder.",
    codeSnippet: {
      filename: "packages/ui/src/experimental/uiSdkElements.ts",
      code: `export const UiTextarea = Html.customElement({
  tag: "ui-textarea",
  properties: { value: Schema.String, autoResize: Schema.Boolean },
  events: { valuechange: Schema.Struct({ value: Schema.String }) }
})`
    },
    timestamp: "10:14 PM",
    reasoning: {
      durationLabel: "Thought for 1.8s",
      body: "1. Map Darklit tokens to --ui-* custom properties.\n2. Bind ui-textarea, ui-select, ui-collapsible, ui-accordion, ui-tabs, and ui-toolbar with Html.customElement.\n3. Keep tool output and parameters behind quiet pill tabs.",
      open: false
    },
    tools: [
      {
        id: "tool-1",
        name: "read_file",
        verb: "Read",
        target: "apps/web/src/styles.css",
        status: "done",
        durationMs: 42,
        inputJson: '{\n  "path": "apps/web/src/styles.css",\n  "startLine": 1,\n  "endLine": 12\n}',
        output: '@import "@ui-sdk/core/layer.css";\n@import "@openagentsinc/ui/styles/layers.css";\n@import "tailwindcss";\n@import "@ui-sdk/core/web.css" layer(components);',
        activeTab: "output"
      },
      {
        id: "tool-2",
        name: "edit_file",
        verb: "Edited",
        target: "packages/ui/src/showcase/ExperimentalChatPage.ts",
        status: "done",
        durationMs: 118,
        inputJson: '{\n  "path": "packages/ui/src/showcase/ExperimentalChatPage.ts",\n  "change": "Add composer, message, and tool accordion"\n}',
        output: "+ <ui-textarea auto-resize>\n+ <ui-accordion multiple>\n+ <ui-tabs value=\"output\">",
        activeTab: "output"
      },
      {
        id: "tool-3",
        name: "run_command",
        verb: "Ran",
        target: "pnpm --dir apps/web build",
        status: "done",
        durationMs: 684,
        inputJson: '{\n  "command": "pnpm --dir apps/web build"\n}',
        output: "1421 modules transformed.\ndist/client/assets/index.css  498.00 kB | gzip: 73.43 kB\nbuilt in 684ms",
        activeTab: "output"
      }
    ],
    openToolIds: ["tool-3"],
    model: "Agent Q",
    stats: "118.4 tok/s · 240ms TTFT",
    feedback: null
  }
]

const makeInitialModel = (): ExperimentalModel => ({
  mode: "build",
  modelId: "agent-q",
  thinking: true,
  webSearch: false,
  draft: "",
  contextFiles: ["apps/web/src/styles.css"],
  turns: [...INITIAL_TURNS],
  streamingTurnId: null,
  nextTurnNumber: 3
})

const modelLabelFor = (id: string): string =>
  MODEL_OPTIONS.find((item) => item.value === id)?.label ?? id

const toolIconFor = (name: string): IconName => {
  if (name === "run_command") return "terminal"
  if (name === "search_web") return "search"
  return "code"
}

const toolStatusLabel = (status: typeof ToolStatus.Type): string => {
  if (status === "running") return "Running"
  if (status === "error") return "Stopped"
  return "Done"
}

const basenameOf = (filePath: string): string => {
  const parts = filePath.split("/")
  return parts[parts.length - 1] ?? filePath
}

const CopyTextCommand = Command.make(
  "ui/ExperimentalChat/CopyText",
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

const SimulateTurnCommand = Command.make(
  "ui/ExperimentalChat/SimulateTurn",
  { args: { turnId: Schema.String }, mode: "switch" },
  ({ turnId }) =>
    Effect.as(
      Effect.sleep("750 millis"),
      ExperimentalMessage.CompletedSimulatedTurn({ turnId })
    )
)

const submitDraft = (model: ExperimentalModel) => {
  const prompt = model.draft.trim()
  if (prompt.length === 0 || model.streamingTurnId !== null) {
    return { model, turnId: null as string | null }
  }
  const userTurnId = `turn-${model.nextTurnNumber}`
  const assistantTurnId = `turn-${model.nextTurnNumber + 1}`
  const modeLabel = model.mode
  const selectedModel = modelLabelFor(model.modelId)

  const userTurn: TurnRecord = {
    id: userTurnId,
    role: "user",
    text: prompt,
    codeSnippet: null,
    timestamp: "Now",
    reasoning: null,
    tools: [],
    openToolIds: [],
    model: null,
    stats: null,
    feedback: null
  }

  const pendingTool: ToolCallRecord = {
    id: `tool-${assistantTurnId}-1`,
    name: model.webSearch ? "search_web" : "read_file",
    verb: model.webSearch ? "Searched" : "Inspected",
    target: model.contextFiles[0] ?? "packages/ui/src/experimental/",
    status: "running",
    durationMs: 0,
    inputJson: JSON.stringify(
      {
        mode: modeLabel,
        thinking: model.thinking,
        contextFiles: model.contextFiles,
        prompt
      },
      null,
      2
    ),
    output: "Running...",
    activeTab: "output"
  }

  const assistantTurn: TurnRecord = {
    id: assistantTurnId,
    role: "assistant",
    text: "Working on it...",
    codeSnippet: null,
    timestamp: "Now",
    reasoning: model.thinking
      ? {
          durationLabel: "Thinking...",
          body: `${modeLabel} · ${selectedModel}`,
          open: false
        }
      : null,
    tools: [pendingTool],
    openToolIds: [pendingTool.id],
    model: selectedModel,
    stats: null,
    feedback: null
  }

  return {
    model: {
      ...model,
      draft: "",
      turns: [...model.turns, userTurn, assistantTurn],
      streamingTurnId: assistantTurnId,
      nextTurnNumber: model.nextTurnNumber + 2
    },
    turnId: assistantTurnId
  }
}

const renderToolGroup = (h: Html.H<typeof ExperimentalMessage.Type>, turn: TurnRecord) => {
  if (turn.tools.length === 0) return null
  return h.div.class("oa-exp-tool-group").children(
    UiAccordion(h)
      .multiple(true)
      .value(turn.openToolIds)
      .on("valuechange", ({ value }) =>
        ExperimentalMessage.ChangedOpenTools({ turnId: turn.id, ids: value })
      )
      .children(
        ...turn.tools.map((tool) => {
          const isOpen = turn.openToolIds.includes(tool.id)
          const durationLabel = tool.status === "running" ? "..." : `${tool.durationMs}ms`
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
                            .children(Icon(h, { name: toolIconFor(tool.name), size: 14 })),
                          h.span.class("oa-exp-tool-verb").children(tool.verb),
                          h.code.class("oa-exp-tool-target").children(tool.target)
                        ),
                        h.span.class("oa-exp-tool-meta").children(
                          h.span.class("oa-exp-tool-status").children(
                            h.span
                              .class("oa-exp-tool-dot")
                              .attr("data-status", tool.status)
                              .attr("aria-hidden", "true"),
                            h.span.children(toolStatusLabel(tool.status))
                          ),
                          h.span.class("oa-exp-tool-duration").children(durationLabel)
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
                    .value(tool.activeTab)
                    .on("valuechange", ({ value }) =>
                      value === "output" || value === "input"
                        ? ExperimentalMessage.ChangedToolTab({
                            turnId: turn.id,
                            toolId: tool.id,
                            tab: value
                          })
                        : undefined
                    )
                    .children(
                      h.div.class("oa-exp-tool-tabs-bar").children(
                        UiTabsList(h)
                          .attr("aria-label", `${tool.name} details`)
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
                              ExperimentalMessage.CopiedText({
                                label: tool.activeTab === "output" ? "tool output" : "tool input",
                                text: tool.activeTab === "output" ? tool.output : tool.inputJson
                              })
                            )
                            .children(
                              h.button
                                .attr("type", "button")
                                .attr("aria-label", `Copy ${tool.name} ${tool.activeTab}`)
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

const renderTurn = (h: Html.H<typeof ExperimentalMessage.Type>, turn: TurnRecord) => {
  if (turn.role === "user") {
    return h.article
      .key(turn.id)
      .class("oa-exp-turn")
      .attr("data-role", "user")
      .children(
        h.div.class("oa-exp-user-bubble").children(turn.text),
        h.div.class("oa-exp-user-meta").children(
          h.span.children(turn.timestamp),
          h.span.class("oa-exp-icon-btn").children(
            UiTooltip(h).children(
              UiTooltipTrigger(h).children(
                UiButton(h)
                  .on("action", () =>
                    ExperimentalMessage.CopiedText({ label: "prompt", text: turn.text })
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

  return h.article
    .key(turn.id)
    .class("oa-exp-turn")
    .attr("data-role", "assistant")
    .children(
      turn.reasoning
        ? UiCollapsible(h)
            .class("oa-exp-reasoning")
            .open(turn.reasoning.open)
            .on("openchange", ({ value }) =>
              ExperimentalMessage.ToggledReasoning({ turnId: turn.id, open: value })
            )
            .children(
              UiCollapsibleTrigger(h).children(
                h.button
                  .attr("type", "button")
                  .attr("aria-expanded", `${turn.reasoning.open}`)
                  .children(
                    Icon(h, { name: "brain", size: 14 }),
                    h.span.children(turn.reasoning.durationLabel),
                    Icon(h, { name: "chevron-down", size: 14 })
                  )
              ),
              UiCollapsiblePanel(h)
                .attr("hidden", turn.reasoning.open ? undefined : "")
                .children(turn.reasoning.body)
            )
        : null,
      renderToolGroup(h, turn),
      h.div.class("oa-exp-assistant-body").children(
        h.p.children(turn.text),
        turn.codeSnippet
          ? h.div.class("oa-exp-code-card").children(
              h.div.class("oa-exp-code-header").children(
                h.span.class("oa-exp-code-filename").children(
                  Icon(h, { name: "code", size: 14 }),
                  h.code.children(turn.codeSnippet.filename)
                ),
                h.span.class("oa-exp-icon-btn").children(
                  UiButton(h)
                    .on("action", () =>
                      ExperimentalMessage.CopiedText({
                        label: "code",
                        text: turn.codeSnippet?.code ?? ""
                      })
                    )
                    .children(
                      h.button
                        .attr("type", "button")
                        .attr("aria-label", "Copy code snippet")
                        .children(Icon(h, { name: "copy", size: 14 }))
                    )
                )
              ),
              h.pre.class("oa-exp-code-pre").children(turn.codeSnippet.code)
            )
          : null
      ),
      h.div.class("oa-exp-turn-footer").children(
        UiToolbar(h)
          .attr("aria-label", "Message actions")
          .children(
            UiToolbarButton(h).children(
              h.span.class("oa-exp-icon-btn").children(
                UiButton(h)
                  .on("action", () =>
                    ExperimentalMessage.CopiedText({ label: "response", text: turn.text })
                  )
                  .children(
                    h.button
                      .attr("type", "button")
                      .attr("aria-label", "Copy response")
                      .children(Icon(h, { name: "copy", size: 14 }))
                  )
              )
            ),
            UiToolbarButton(h).children(
              h.span.class("oa-exp-icon-btn").children(
                UiButton(h)
                  .on("action", () => ExperimentalMessage.RetriedTurn({ turnId: turn.id }))
                  .children(
                    h.button
                      .attr("type", "button")
                      .attr("aria-label", "Retry response")
                      .children(Icon(h, { name: "refresh", size: 14 }))
                  )
              )
            ),
            h.span.class("oa-exp-icon-btn").children(
              UiToggle(h)
                .pressed(turn.feedback === "up")
                .on("pressedchange", ({ value }) =>
                  ExperimentalMessage.SetFeedback({
                    turnId: turn.id,
                    kind: "up",
                    pressed: value
                  })
                )
                .children(
                  h.button
                    .attr("type", "button")
                    .attr("aria-label", "Good response")
                    .children(Icon(h, { name: "check", size: 14 }))
                )
            ),
            h.span.class("oa-exp-icon-btn").children(
              UiToggle(h)
                .pressed(turn.feedback === "down")
                .on("pressedchange", ({ value }) =>
                  ExperimentalMessage.SetFeedback({
                    turnId: turn.id,
                    kind: "down",
                    pressed: value
                  })
                )
                .children(
                  h.button
                    .attr("type", "button")
                    .attr("aria-label", "Poor response")
                    .children(Icon(h, { name: "x", size: 14 }))
                )
            )
          ),
        h.span.class("oa-exp-turn-stats").children(
          [turn.model, turn.stats].filter((part): part is string => Boolean(part)).join(" · ")
        )
      )
    )
}

export const ExperimentalChatPage = Html.component({
  name: "ExperimentalChatPage",
  model: ExperimentalModel,
  message: ExperimentalMessage
}).make({
  init: () => makeInitialModel(),
  update: {
    ChangedMode: ($, { mode }) => $.evolve({ mode }),
    ChangedModel: ($, { modelId }) => $.evolve({ modelId }),
    ToggledThinking: ($, { pressed }) => $.evolve({ thinking: pressed }),
    ToggledWebSearch: ($, { pressed }) => $.evolve({ webSearch: pressed }),
    UpdatedDraft: ($, { value }) => $.evolve({ draft: value }),
    AddedContextFile: ($) => {
      const next = SAMPLE_CONTEXT_FILES.find((file) => !$.model.contextFiles.includes(file))
      if (!next) return $.model
      return $.evolve({ contextFiles: [...$.model.contextFiles, next] })
    },
    RemovedContextFile: ($, { path }) =>
      $.evolve({ contextFiles: $.model.contextFiles.filter((file) => file !== path) }),
    SubmittedPrompt: ($) => {
      const { model, turnId } = submitDraft($.model)
      if (!turnId) return $.model
      return $.set(model).run(SimulateTurnCommand.make({ turnId }))
    },
    StoppedStream: ($) => {
      const activeId = $.model.streamingTurnId
      if (!activeId) return $.model
      return $.evolve({
        streamingTurnId: null,
        turns: $.model.turns.map((turn) =>
          turn.id !== activeId
            ? turn
            : {
                ...turn,
                text: "Stopped.",
                stats: "Cancelled",
                tools: turn.tools.map((tool) =>
                  tool.status === "running"
                    ? { ...tool, status: "error", durationMs: 210, output: "Aborted." }
                    : tool
                )
              }
        )
      }).run(Command.interrupt(SimulateTurnCommand))
    },
    CompletedSimulatedTurn: ($, { turnId }) => {
      if ($.model.streamingTurnId !== turnId) return $.model
      return $.evolve({
        streamingTurnId: null,
        turns: $.model.turns.map((turn) =>
          turn.id !== turnId
            ? turn
            : {
                ...turn,
                text: `Completed in ${$.model.mode} mode with ${modelLabelFor($.model.modelId)}.`,
                reasoning: turn.reasoning
                  ? { ...turn.reasoning, durationLabel: "Thought for 0.7s" }
                  : null,
                stats: "132.0 tok/s · 190ms TTFT",
                tools: turn.tools.map((tool) => ({
                  ...tool,
                  status: "done",
                  durationMs: 340,
                  output: `Checked ${tool.target}\n0 warnings · 0 errors`
                }))
              }
        )
      })
    },
    ToggledReasoning: ($, { turnId, open }) =>
      $.evolve({
        turns: $.model.turns.map((turn) =>
          turn.id === turnId && turn.reasoning
            ? { ...turn, reasoning: { ...turn.reasoning, open } }
            : turn
        )
      }),
    ChangedOpenTools: ($, { turnId, ids }) =>
      $.evolve({
        turns: $.model.turns.map((turn) =>
          turn.id === turnId ? { ...turn, openToolIds: ids } : turn
        )
      }),
    ChangedToolTab: ($, { turnId, toolId, tab }) =>
      $.evolve({
        turns: $.model.turns.map((turn) =>
          turn.id !== turnId
            ? turn
            : {
                ...turn,
                tools: turn.tools.map((tool) =>
                  tool.id === toolId ? { ...tool, activeTab: tab } : tool
                )
              }
        )
      }),
    CopiedText: ($, { label, text }) => $.run(CopyTextCommand.make({ label, text })),
    RetriedTurn: ($, { turnId }) => {
      const target = $.model.turns.find((turn) => turn.id === turnId)
      if (!target || target.role !== "assistant") return $.model
      return $.evolve({
        streamingTurnId: turnId,
        turns: $.model.turns.map((turn) =>
          turn.id !== turnId
            ? turn
            : {
                ...turn,
                text: "Regenerating...",
                stats: null,
                tools: turn.tools.map((tool) => ({
                  ...tool,
                  status: "running",
                  output: "Running..."
                }))
              }
        )
      }).run(SimulateTurnCommand.make({ turnId }))
    },
    SetFeedback: ($, { turnId, kind, pressed }) =>
      $.evolve({
        turns: $.model.turns.map((turn) =>
          turn.id === turnId ? { ...turn, feedback: pressed ? kind : null } : turn
        )
      }),
    ResetThread: ($) => $.set(makeInitialModel()).run(Command.interrupt(SimulateTurnCommand))
  },
  view: (h, model) => {
    const isStreaming = model.streamingTurnId !== null
    const canSend = model.draft.trim().length > 0
    const hasMoreFiles = SAMPLE_CONTEXT_FILES.some((file) => !model.contextFiles.includes(file))

    return h.div
      .attr("data-experimental-chat", "true")
      .children(
        UiOverlayHost(h),
        h.header.class("oa-exp-header").children(
          h.div.class("oa-exp-header-left").children(
            h.h1.class("oa-exp-title").children("Experimental Chat"),
            h.span.class("oa-exp-pill").children("ui-sdk")
          ),
          h.div.class("oa-exp-header-actions").children(
            UiSegmentedControl(h)
              .attr("aria-label", "Agent mode")
              .value(model.mode)
              .on("valuechange", ({ value }) =>
                value === "build" || value === "plan" || value === "ask"
                  ? ExperimentalMessage.ChangedMode({ mode: value })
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
                .on("action", () => ExperimentalMessage.ResetThread())
                .children(h.button.attr("type", "button").children("Reset"))
            )
          )
        ),
        h.main
          .class("oa-exp-thread")
          .attr("aria-label", "Conversation")
          .children(
            h.div.class("oa-exp-thread-inner").children(
              ...model.turns.map((turn) => renderTurn(h, turn))
            )
          ),
        h.footer.class("oa-exp-composer-dock").children(
          h.div.class("oa-exp-composer-card").children(
            model.contextFiles.length > 0
              ? h.div.class("oa-exp-chips").children(
                  ...model.contextFiles.map((file) =>
                    h.span
                      .key(file)
                      .class("oa-exp-chip")
                      .children(
                        Icon(h, { name: "paperclip", size: 14 }),
                        h.span.children(basenameOf(file)),
                        UiButton(h)
                          .on("action", () => ExperimentalMessage.RemovedContextFile({ path: file }))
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
                .on("valuechange", ({ value }) => ExperimentalMessage.UpdatedDraft({ value }))
                .children(
                  h.textarea
                    .attr("aria-label", "Message")
                    .attr("rows", "2")
                    .attr("placeholder", "Ask anything...")
                    .value(model.draft)
                    .on("input", ({ value }) => ExperimentalMessage.UpdatedDraft({ value }))
                    .on(
                      "keydown",
                      (ev) => {
                        if (ev.key === "Enter" && !ev.shift && !ev.meta && !ev.ctrl) {
                          return ExperimentalMessage.SubmittedPrompt()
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
                  h.span.class("oa-exp-icon-btn").children(
                    UiButton(h)
                      .disabled(!hasMoreFiles)
                      .on("action", () => ExperimentalMessage.AddedContextFile())
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-label", "Attach context file")
                          .children(Icon(h, { name: "plus", size: 16 }))
                      )
                  ),
                  UiSelect(h)
                    .value(model.modelId)
                    .on("valuechange", ({ value }) =>
                      value ? ExperimentalMessage.ChangedModel({ modelId: value }) : undefined
                    )
                    .children(
                      UiSelectTrigger(h).children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-label", "Model")
                          .children(
                            UiSelectValue(h).children(modelLabelFor(model.modelId)),
                            Icon(h, { name: "chevron-down", size: 14 })
                          )
                      ),
                      UiSelectContent(h).children(
                        ...MODEL_OPTIONS.map((opt) =>
                          UiSelectItem(h)
                            .key(opt.value)
                            .attr("value", opt.value)
                            .children(
                              opt.label,
                              UiSelectItemIndicator(h).children(
                                Icon(h, { name: "check", size: 14 })
                              )
                            )
                        )
                      )
                    ),
                  UiToggle(h)
                    .pressed(model.thinking)
                    .on("pressedchange", ({ value }) =>
                      ExperimentalMessage.ToggledThinking({ pressed: value })
                    )
                    .children(
                      h.button
                        .attr("type", "button")
                        .children(Icon(h, { name: "sparkles", size: 14 }), "Think")
                    ),
                  UiToggle(h)
                    .pressed(model.webSearch)
                    .on("pressedchange", ({ value }) =>
                      ExperimentalMessage.ToggledWebSearch({ pressed: value })
                    )
                    .children(
                      h.button
                        .attr("type", "button")
                        .children(Icon(h, { name: "search", size: 14 }), "Search")
                    )
                ),
              h.div.class("oa-exp-send-btn").children(
                isStreaming
                  ? UiButton(h)
                      .on("action", () => ExperimentalMessage.StoppedStream())
                      .children(
                        h.button
                          .attr("type", "button")
                          .attr("aria-label", "Stop generating")
                          .children(Icon(h, { name: "stop", size: 14 }))
                      )
                  : UiButton(h)
                      .disabled(!canSend)
                      .on("action", () => ExperimentalMessage.SubmittedPrompt())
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
