import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  DesktopApprovalDock,
  DesktopArtifactPane,
  DesktopCommandPalette,
  DesktopFindBar,
  DesktopFrame,
  DesktopMcpPanel,
  DesktopModeSegmented,
  DesktopQuickEntry,
  DesktopThinkingDisclosure,
  DesktopToolCallDisclosure,
  DesktopUserBubble,
  DesktopAssistantTurn,
  DesktopWorkingMark,
  Icon,
  OAComposer,
  SegmentedControl,
  Switch,
  ThemeToggle,
  UiThemeMode,
  countFindMatches,
  type DesktopArtifactVersion,
  type DesktopArtifactViewMode,
  type DesktopCommandItem,
  type DesktopFeedbackVote,
  type DesktopMcpServerItem,
  type DesktopMcpTransport,
  type DesktopMode,
  type DesktopProjectItem,
  type DesktopStarterPrompt,
  type DesktopThreadItem
} from "@openagentsinc/ui"

export const UiDesktopKitPageProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiDesktopKitPageProps = typeof UiDesktopKitPageProps.Type

export const UiDesktopKitPageEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiDesktopKitPageEvents = typeof UiDesktopKitPageEvents.Type

const DesktopModeSchema = Schema.Literals(["chat", "cowork", "code"])
const DesktopPaletteSchema = Schema.Literals(["warm", "neutral"])
const DesktopDensitySchema = Schema.Literals(["compact", "default", "comfortable"])
const ArtifactViewModeSchema = Schema.Literals(["preview", "diff", "raw"])
const FeedbackVoteSchema = Schema.Literals(["none", "up", "down"])
const ApprovalDecisionSchema = Schema.Literals(["pending", "denied", "once", "session"])
const QuickModeSchema = Schema.Literals(["chat", "code"])
const McpTransportSchema = Schema.Literals(["stdio", "sse"])

const ThreadRowSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  group: Schema.Literals(["Today", "Yesterday", "Previous 7 days"]),
  mode: DesktopModeSchema,
  projectId: Schema.optional(Schema.String)
})

const McpServerRowSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  transport: McpTransportSchema,
  target: Schema.String,
  enabled: Schema.Boolean,
  status: Schema.Literals(["connected", "disabled", "error"]),
  tools: Schema.Array(Schema.String)
})

const UiDesktopKitPageModel = Schema.Struct({
  palette: DesktopPaletteSchema,
  density: DesktopDensitySchema,
  sidebarCollapsed: Schema.Boolean,
  mode: DesktopModeSchema,
  activeProjectId: Schema.NullOr(Schema.String),
  threads: Schema.Array(ThreadRowSchema),
  activeThreadId: Schema.NullOr(Schema.String),
  showArtifactInFrame: Schema.Boolean,
  frameLastPrompt: Schema.NullOr(Schema.String),
  thinkingOpen: Schema.Boolean,
  thinkingStreaming: Schema.Boolean,
  toolOpen: Schema.Boolean,
  msgCopied: Schema.Boolean,
  msgVote: FeedbackVoteSchema,
  msgRetryCount: Schema.Number,
  artifactVersion: Schema.Number,
  artifactViewMode: ArtifactViewModeSchema,
  artifactCopied: Schema.Boolean,
  artifactSaved: Schema.Boolean,
  quickPrompt: Schema.String,
  quickMode: QuickModeSchema,
  quickLastSubmitted: Schema.NullOr(Schema.String),
  paletteQuery: Schema.String,
  paletteIndex: Schema.Number,
  paletteLastTriggered: Schema.NullOr(Schema.String),
  findQuery: Schema.String,
  findIndex: Schema.Number,
  approvalDecision: ApprovalDecisionSchema,
  pickedQuestionId: Schema.NullOr(Schema.String),
  mcpServers: Schema.Array(McpServerRowSchema),
  mcpShowAddForm: Schema.Boolean,
  mcpDraftName: Schema.String,
  mcpDraftTransport: McpTransportSchema,
  mcpDraftTarget: Schema.String
})

const UiDesktopKitPageMessage = UiSchema.TaggedEnum({
  ClickedToggleTheme: {},
  ChangedPalette: { palette: DesktopPaletteSchema },
  ChangedDensity: { density: DesktopDensitySchema },
  ToggledSidebar: {},
  ChangedMode: { mode: DesktopModeSchema },
  ClickedNewChat: {},
  SelectedProject: { projectId: Schema.NullOr(Schema.String) },
  SelectedThread: { threadId: Schema.String },
  DeletedThread: { threadId: Schema.String },
  PickedStarter: { title: Schema.String, prompt: Schema.String, mode: DesktopModeSchema },
  ToggledArtifactInFrame: {},
  FrameComposerSubmitted: { prompt: Schema.String },
  ToggledThinking: {},
  ToggledThinkingStreaming: { checked: Schema.Boolean },
  ToggledToolCall: {},
  CopiedMessage: {},
  RetriedMessage: {},
  VotedMessage: { vote: FeedbackVoteSchema },
  SelectedArtifactVersion: { version: Schema.Number },
  ChangedArtifactViewMode: { mode: ArtifactViewModeSchema },
  CopiedArtifact: {},
  SavedArtifact: {},
  UpdatedQuickPrompt: { value: Schema.String },
  ToggledQuickMode: {},
  SubmittedQuickPrompt: {},
  ClearedQuickPrompt: {},
  UpdatedPaletteQuery: { query: Schema.String },
  MovedPaletteSelection: { index: Schema.Number },
  TriggeredPaletteItem: { label: Schema.String },
  UpdatedFindQuery: { query: Schema.String },
  SteppedFindPrev: {},
  SteppedFindNext: {},
  ClearedFind: {},
  DecidedApproval: { decision: ApprovalDecisionSchema },
  PickedQuestionOption: { id: Schema.String },
  ToggledMcpServer: { id: Schema.String },
  RemovedMcpServer: { id: Schema.String },
  ToggledMcpAddForm: {},
  ChangedMcpDraftName: { name: Schema.String },
  ChangedMcpDraftTransport: { transport: McpTransportSchema },
  ChangedMcpDraftTarget: { target: Schema.String },
  SubmittedMcpDraft: {}
})

const DEMO_PROJECTS: ReadonlyArray<DesktopProjectItem> = [
  { id: "oa-web", name: "openagents/web", color: "#c96442" },
  { id: "psionic", name: "psionic/kernels", color: "#2a7d56" },
  { id: "coax", name: "coax/compiler", color: "#2d6bc4" }
]

const INITIAL_THREADS: ReadonlyArray<DesktopThreadItem> = [
  {
    id: "t-scroll",
    title: "Fix root viewport wheel scroll lock",
    group: "Today",
    mode: "code",
    projectId: "oa-web"
  },
  {
    id: "t-composer",
    title: "ProseMirror headless editor port",
    group: "Today",
    mode: "code",
    projectId: "oa-web"
  },
  {
    id: "t-cowork",
    title: "Release notes & milestone checklist",
    group: "Yesterday",
    mode: "cowork",
    projectId: "coax"
  },
  {
    id: "t-metal",
    title: "FlashAttention Metal tile benchmark",
    group: "Previous 7 days",
    mode: "chat",
    projectId: "psionic"
  }
]

const DEMO_STARTERS: ReadonlyArray<DesktopStarterPrompt> = [
  {
    id: "s-diff",
    title: "Review uncommitted patch",
    description: "Inspect diffs, verify invariants, and flag edge cases.",
    prompt: "Review our current git diff and list any regressions or missing tests.",
    mode: "code"
  },
  {
    id: "s-plan",
    title: "Draft architecture plan",
    description: "Break down a multi-pane desktop workflow cleanly.",
    prompt: "Outline the state machine and keyboard shortcuts for a split artifact pane.",
    mode: "chat"
  },
  {
    id: "s-cowork",
    title: "Coordinate workspace tasks",
    description: "Run parallel file audits and synthesize a concise brief.",
    prompt: "Audit all UI token files and summarize contrast and spacing inconsistencies.",
    mode: "cowork"
  },
  {
    id: "s-perf",
    title: "Profile bundle size",
    description: "Check tree-shaking boundaries across web and mobile targets.",
    prompt: "Measure the gzipped delta of our latest desktop kit modules.",
    mode: "code"
  }
]

const ARTIFACT_VERSIONS: ReadonlyArray<DesktopArtifactVersion> = [
  {
    version: 1,
    label: "Initial root scroll rules",
    timestamp: "10:14 AM",
    previewSummary: "Original stylesheet trapped mouse wheel gestures inside body via overflow-x: hidden + overscroll-behavior: none.",
    previewHighlights: ["html/body competing scrollers", "wheel delta trapped"],
    code: [
      "@layer base {",
      "  html,",
      "  :host {",
      "    overflow-x: hidden;",
      "    max-width: 100%;",
      "  }",
      "  body {",
      "    overflow-x: hidden;",
      "    overscroll-behavior: none;",
      "  }",
      "}"
    ].join("\n")
  },
  {
    version: 2,
    label: "Switch to overflow-x: clip",
    timestamp: "10:21 AM",
    previewSummary: "Replaces overflow-x: hidden with clip so body never becomes a non-viewport scroll container, unlocking native wheel scrolling.",
    previewHighlights: ["overflow-x: clip", "Single viewport scroller", "Zero horizontal drift"],
    code: [
      "@layer base {",
      "  html,",
      "  :host {",
      "    overflow-x: clip;",
      "    max-width: 100%;",
      "    overscroll-behavior: none;",
      "  }",
      "  body {",
      "    overflow-x: clip;",
      "    max-width: 100%;",
      "  }",
      "}"
    ].join("\n")
  },
  {
    version: 3,
    label: "Add Retina hairline & density tokens",
    timestamp: "10:38 AM",
    previewSummary: "Adds Desktop Kit elevation, 0.5px/0.333px Retina hairline scaling, and --dk-rem-scale compact/default/comfortable density.",
    previewHighlights: ["Retina 0.5px hairlines", "Double-ring panels", "Density scale"],
    code: [
      "@layer base {",
      "  html,",
      "  :host {",
      "    overflow-x: clip;",
      "    max-width: 100%;",
      "    overscroll-behavior: none;",
      "  }",
      "  body {",
      "    overflow-x: clip;",
      "    max-width: 100%;",
      "  }",
      "}",
      "@media (min-resolution: 2dppx) {",
      "  .dk-surface { --dk-hairline: 0.5px; }",
      "}"
    ].join("\n")
  }
]

const COMMAND_PALETTE_ITEMS: ReadonlyArray<DesktopCommandItem> = [
  { id: "new-chat", group: "Actions", label: "New conversation", shortcut: "⌘N", icon: "plus" },
  { id: "toggle-sidebar", group: "Actions", label: "Toggle sidebar", shortcut: "⌘B", icon: "panel-left" },
  { id: "open-artifact", group: "Actions", label: "Toggle artifact split pane", shortcut: "⌘\\", icon: "columns" },
  { id: "switch-code", group: "Actions", label: "Switch to Code mode", shortcut: "⌘3", icon: "code" },
  { id: "thread-scroll", group: "Threads", label: "Fix root viewport wheel scroll lock", subtitle: "Today · Code", icon: "message-square" },
  { id: "thread-composer", group: "Threads", label: "ProseMirror headless editor port", subtitle: "Today · Code", icon: "message-square" },
  { id: "outline-tokens", group: "Outline", label: "1. Elevation, Hairlines & Focus Halos", icon: "palette" },
  { id: "outline-mcp", group: "Outline", label: "5. MCP Server Registry Panel", icon: "terminal" }
]

const FIND_SAMPLE_TEXT =
  "Desktop Kit renders crisp Retina hairlines, double-ring elevation panels, smooth grid-template-rows disclosures, and asymmetric hover-reveal message actions. Every Desktop Kit control is built in pure effect/ui with keyboard navigation and zero React runtime overhead."

const INITIAL_MCP_SERVERS: ReadonlyArray<DesktopMcpServerItem> = [
  {
    id: "mcp-fs",
    name: "workspace-filesystem",
    transport: "stdio",
    target: "npx -y @modelcontextprotocol/server-filesystem ~/work/openagents",
    enabled: true,
    status: "connected",
    tools: ["read_file", "search_files", "list_dir", "write_patch"]
  },
  {
    id: "mcp-git",
    name: "git-inspector",
    transport: "stdio",
    target: "openagents-mcp-git --repo ~/work/openagents",
    enabled: true,
    status: "connected",
    tools: ["git_status", "git_diff", "git_log"]
  },
  {
    id: "mcp-linear",
    name: "issue-tracker-sse",
    transport: "sse",
    target: "https://mcp.openagents.local/issues/sse",
    enabled: false,
    status: "disabled",
    tools: ["list_issues", "create_issue", "comment_issue"]
  }
]

const DEMO_QUESTION_OPTIONS = [
  {
    id: "warm",
    label: "Warm Editorial Paper",
    hint: "Parchment light / warm charcoal dark surfaces with terracotta accent."
  },
  {
    id: "neutral",
    label: "OpenAgents Monochrome",
    hint: "Crisp neutral surfaces tuned for high-contrast code and diff review."
  },
  {
    id: "adaptive",
    label: "Follow Workspace Mode",
    hint: "Warm palette in Chat/Cowork, monochrome precision in Code mode."
  }
] as const

const SectionHeader = <Msg>(
  h: Html.H<Msg>,
  eyebrow: string,
  title: string,
  description: string
) =>
  h.div.class("mb-4 flex flex-col gap-1").children(
    h.div.class("flex items-center gap-2").children(
      Badge(h, { color: "secondary", variant: "soft", size: "sm", pill: true, children: eyebrow })
    ),
    h.h2.class("heading-sm text-primary").children(title),
    h.p.class("text-xs text-secondary").children(description)
  )

export const UiDesktopKitPage = Html.component({
  name: "UiDesktopKitPage",
  props: UiDesktopKitPageProps,
  model: UiDesktopKitPageModel,
  message: UiDesktopKitPageMessage,
  events: UiDesktopKitPageEvents,
  restore: false
}).make({
  init: () => ({
    palette: "warm" as const,
    density: "default" as const,
    sidebarCollapsed: false,
    mode: "code" as const,
    activeProjectId: null,
    threads: INITIAL_THREADS,
    activeThreadId: "t-scroll",
    showArtifactInFrame: true,
    frameLastPrompt: null,
    thinkingOpen: true,
    thinkingStreaming: false,
    toolOpen: true,
    msgCopied: false,
    msgVote: "none" as const,
    msgRetryCount: 0,
    artifactVersion: 2,
    artifactViewMode: "diff" as const,
    artifactCopied: false,
    artifactSaved: false,
    quickPrompt: "",
    quickMode: "code" as const,
    quickLastSubmitted: null,
    paletteQuery: "",
    paletteIndex: 0,
    paletteLastTriggered: null,
    findQuery: "Desktop Kit",
    findIndex: 0,
    approvalDecision: "pending" as const,
    pickedQuestionId: "warm",
    mcpServers: INITIAL_MCP_SERVERS,
    mcpShowAddForm: false,
    mcpDraftName: "",
    mcpDraftTransport: "stdio" as const,
    mcpDraftTarget: ""
  }),
  update: {
    ClickedToggleTheme: ($) => $.emit(UiDesktopKitPageEvents.RequestedToggleTheme()),
    ChangedPalette: ($, { palette }) => $.evolve({ palette }),
    ChangedDensity: ($, { density }) => $.evolve({ density }),
    ToggledSidebar: ($) => $.evolve({ sidebarCollapsed: !$.model.sidebarCollapsed }),
    ChangedMode: ($, { mode }) => $.evolve({ mode }),
    ClickedNewChat: ($) => $.evolve({ activeThreadId: null, frameLastPrompt: null }),
    SelectedProject: ($, { projectId }) => $.evolve({ activeProjectId: projectId }),
    SelectedThread: ($, { threadId }) => {
      const target = $.model.threads.find((t) => t.id === threadId)
      return $.evolve({
        activeThreadId: threadId,
        mode: target !== undefined ? target.mode : $.model.mode
      })
    },
    DeletedThread: ($, { threadId }) => {
      const remaining = $.model.threads.filter((t) => t.id !== threadId)
      return $.evolve({
        threads: remaining,
        activeThreadId: $.model.activeThreadId === threadId ? (remaining[0]?.id ?? null) : $.model.activeThreadId
      })
    },
    PickedStarter: ($, { title, prompt, mode }) => {
      const id = `t-starter-${$.model.threads.length + 1}`
      return $.evolve({
        mode,
        activeThreadId: id,
        frameLastPrompt: prompt,
        threads: [{ id, title, group: "Today" as const, mode }, ...$.model.threads]
      })
    },
    ToggledArtifactInFrame: ($) => $.evolve({ showArtifactInFrame: !$.model.showArtifactInFrame }),
    FrameComposerSubmitted: ($, { prompt }) => {
      const trimmed = prompt.trim()
      if (trimmed.length === 0) return $.evolve({})
      const id = `t-user-${$.model.threads.length + 1}`
      return $.evolve({
        activeThreadId: id,
        frameLastPrompt: trimmed,
        threads: [
          {
            id,
            title: trimmed.length > 42 ? `${trimmed.slice(0, 42)}…` : trimmed,
            group: "Today" as const,
            mode: $.model.mode
          },
          ...$.model.threads
        ]
      })
    },
    ToggledThinking: ($) => $.evolve({ thinkingOpen: !$.model.thinkingOpen }),
    ToggledThinkingStreaming: ($, { checked }) => $.evolve({ thinkingStreaming: checked }),
    ToggledToolCall: ($) => $.evolve({ toolOpen: !$.model.toolOpen }),
    CopiedMessage: ($) => $.evolve({ msgCopied: !$.model.msgCopied }),
    RetriedMessage: ($) => $.evolve({ msgRetryCount: $.model.msgRetryCount + 1 }),
    VotedMessage: ($, { vote }) => $.evolve({ msgVote: vote }),
    SelectedArtifactVersion: ($, { version }) =>
      $.evolve({ artifactVersion: version, artifactCopied: false, artifactSaved: false }),
    ChangedArtifactViewMode: ($, { mode }) => $.evolve({ artifactViewMode: mode }),
    CopiedArtifact: ($) => $.evolve({ artifactCopied: true }),
    SavedArtifact: ($) => $.evolve({ artifactSaved: true }),
    UpdatedQuickPrompt: ($, { value }) => $.evolve({ quickPrompt: value }),
    ToggledQuickMode: ($) =>
      $.evolve({ quickMode: $.model.quickMode === "code" ? "chat" : "code" }),
    SubmittedQuickPrompt: ($) => {
      const trimmed = $.model.quickPrompt.trim()
      if (trimmed.length === 0) return $.evolve({})
      return $.evolve({
        quickPrompt: "",
        quickLastSubmitted: `[${$.model.quickMode}] ${trimmed}`
      })
    },
    ClearedQuickPrompt: ($) => $.evolve({ quickPrompt: "" }),
    UpdatedPaletteQuery: ($, { query }) => $.evolve({ paletteQuery: query, paletteIndex: 0 }),
    MovedPaletteSelection: ($, { index }) => $.evolve({ paletteIndex: index }),
    TriggeredPaletteItem: ($, { label }) => $.evolve({ paletteLastTriggered: label }),
    UpdatedFindQuery: ($, { query }) => $.evolve({ findQuery: query, findIndex: 0 }),
    SteppedFindPrev: ($) => {
      const total = countFindMatches(FIND_SAMPLE_TEXT, $.model.findQuery)
      if (total === 0) return $.evolve({})
      return $.evolve({ findIndex: ($.model.findIndex - 1 + total) % total })
    },
    SteppedFindNext: ($) => {
      const total = countFindMatches(FIND_SAMPLE_TEXT, $.model.findQuery)
      if (total === 0) return $.evolve({})
      return $.evolve({ findIndex: ($.model.findIndex + 1) % total })
    },
    ClearedFind: ($) => $.evolve({ findQuery: "", findIndex: 0 }),
    DecidedApproval: ($, { decision }) => $.evolve({ approvalDecision: decision }),
    PickedQuestionOption: ($, { id }) => $.evolve({ pickedQuestionId: id }),
    ToggledMcpServer: ($, { id }) =>
      $.evolve({
        mcpServers: $.model.mcpServers.map((s) =>
          s.id === id
            ? {
                ...s,
                enabled: !s.enabled,
                status: !s.enabled ? ("connected" as const) : ("disabled" as const)
              }
            : s
        )
      }),
    RemovedMcpServer: ($, { id }) =>
      $.evolve({
        mcpServers: $.model.mcpServers.filter((s) => s.id !== id)
      }),
    ToggledMcpAddForm: ($) => $.evolve({ mcpShowAddForm: !$.model.mcpShowAddForm }),
    ChangedMcpDraftName: ($, { name }) => $.evolve({ mcpDraftName: name }),
    ChangedMcpDraftTransport: ($, { transport }) => $.evolve({ mcpDraftTransport: transport }),
    ChangedMcpDraftTarget: ($, { target }) => $.evolve({ mcpDraftTarget: target }),
    SubmittedMcpDraft: ($) => {
      const name = $.model.mcpDraftName.trim()
      const target = $.model.mcpDraftTarget.trim()
      if (name.length === 0 || target.length === 0) return $.evolve({})
      const id = `mcp-custom-${$.model.mcpServers.length + 1}`
      return $.evolve({
        mcpShowAddForm: false,
        mcpDraftName: "",
        mcpDraftTarget: "",
        mcpServers: [
          {
            id,
            name,
            transport: $.model.mcpDraftTransport,
            target,
            enabled: true,
            status: "connected" as const,
            tools: ["ping", "list_resources", "call_tool"]
          },
          ...$.model.mcpServers
        ]
      })
    }
  },
  view: (h, model) => {
    const theme = h.props.theme
    const activeThread = model.threads.find((t) => t.id === model.activeThreadId) ?? null
    const connectedMcpCount = model.mcpServers.filter((s) => s.enabled && s.status === "connected").length

    return h.main
      .attrs({ "data-testid": "ui-desktop-kit-page" })
      .class("mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-8")
      .children(
        // Hero Header + Cross-Navigation
        h.div.class("flex flex-wrap items-center justify-between gap-4 border-b border-default pb-6").children(
          h.div.children(
            h.div.class("mb-2 flex flex-wrap items-center gap-2").children(
              Badge(h, { color: "info", variant: "soft", pill: true, children: "Desktop Kit" }),
              Badge(h, { color: "success", variant: "outline", pill: true, children: "Pure Effect UI" }),
              Badge(h, { color: "secondary", variant: "outline", pill: true, children: "Zero React" })
            ),
            h.h1.class("heading-xl text-primary").children("OpenAgents Desktop Kit"),
            h.p.class("mt-1 max-w-2xl text-sm text-secondary").children(
              "Direct clean-room Effect UI port of desktop shell primitives: collapsible sidebar, Chat / Cowork / Code switcher, fluid-measure turns, thinking & tool disclosures, versioned artifact diff pane, Spotlight quick entry, command palette, find bar, approval dock, and MCP manager."
            )
          ),
          h.div.class("flex flex-wrap items-center gap-2").children(
            ThemeToggle(h, {
              theme,
              showLabel: true,
              testId: "ui-desktop-kit-theme-toggle",
              onToggle: UiDesktopKitPageMessage.ClickedToggleTheme()
            }),
            ButtonLink(h, {
              href: "/ui/composer",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [Icon(h, { name: "sparkles", size: 14 }), h.span("OA Composer")]
            }),
            ButtonLink(h, {
              href: "/ui",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [Icon(h, { name: "arrow-left", size: 14 }), h.span("All UI Components")]
            })
          )
        ),

        // Live Token & Density Controls Bar
        Card(h, { elevation: "secondary", className: "p-4" }).children(
          h.div.class("flex flex-wrap items-center justify-between gap-4").children(
            h.div.class("flex flex-wrap items-center gap-4").children(
              h.div.class("flex items-center gap-2").children(
                h.span.class("text-xs font-medium text-secondary").children("Palette"),
                SegmentedControl(h, {
                  key: "dk-palette-control",
                  value: model.palette,
                  size: "sm",
                  ariaLabel: "Desktop kit palette",
                  testId: "dk-palette-control",
                  options: [
                    { value: "warm", label: "Warm Paper" },
                    { value: "neutral", label: "Monochrome" }
                  ],
                  onChange: (value) =>
                    value === "warm" || value === "neutral"
                      ? UiDesktopKitPageMessage.ChangedPalette({ palette: value })
                      : undefined
                })
              ),
              h.div.class("flex items-center gap-2").children(
                h.span.class("text-xs font-medium text-secondary").children("Density"),
                SegmentedControl(h, {
                  key: "dk-density-control",
                  value: model.density,
                  size: "sm",
                  ariaLabel: "Desktop kit density",
                  testId: "dk-density-control",
                  options: [
                    { value: "compact", label: "Compact" },
                    { value: "default", label: "Default" },
                    { value: "comfortable", label: "Comfortable" }
                  ],
                  onChange: (value) =>
                    value === "compact" || value === "default" || value === "comfortable"
                      ? UiDesktopKitPageMessage.ChangedDensity({ density: value })
                      : undefined
                })
              )
            ),
            h.div.class("flex flex-wrap items-center gap-2 text-xs text-secondary").children(
              Badge(h, { color: "secondary", variant: "soft", size: "sm", children: "Retina 0.5px hairlines" }),
              Badge(h, { color: "secondary", variant: "soft", size: "sm", children: "Double-ring panels" }),
              Badge(h, { color: "secondary", variant: "soft", size: "sm", children: "Feathered focus ring" })
            )
          )
        ),

        // Scoped Desktop Kit Surface
        h.div
          .class("dk-surface space-y-6")
          .attrs({
            "data-dk-theme": theme,
            "data-dk-palette": model.palette,
            "data-dk-density": model.density,
            "data-testid": "dk-surface"
          })
          .children(
            // 1. Desktop Frame + Sidebar + Mode Switcher + Embedded OAComposer
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "01 · Shell & Navigation",
                "Desktop Frame, Collapsible Sidebar & Mode Switcher",
                "Try collapsing the sidebar, filtering by project swatch, switching Chat / Cowork / Code modes, clicking New chat to see the Starter Grid, or submitting a prompt through the embedded OAComposer."
              ),
              DesktopFrame(h, {
                mode: model.mode,
                sidebarCollapsed: model.sidebarCollapsed,
                projects: DEMO_PROJECTS,
                activeProjectId: model.activeProjectId,
                threads: model.threads,
                activeThreadId: model.activeThreadId,
                starters: DEMO_STARTERS,
                runtimeConnected: true,
                workspaceLabel: "~/work/openagents",
                modelLabel: "Gemini 4 Neon",
                mcpCount: connectedMcpCount,
                showArtifactPane: model.showArtifactInFrame,
                onToggleSidebar: () => UiDesktopKitPageMessage.ToggledSidebar(),
                onChangeMode: (mode: DesktopMode) => UiDesktopKitPageMessage.ChangedMode({ mode }),
                onNewChat: () => UiDesktopKitPageMessage.ClickedNewChat(),
                onSelectProject: (projectId) => UiDesktopKitPageMessage.SelectedProject({ projectId }),
                onSelectThread: (threadId) => UiDesktopKitPageMessage.SelectedThread({ threadId }),
                onDeleteThread: (threadId) => UiDesktopKitPageMessage.DeletedThread({ threadId }),
                onPickStarter: (starter) =>
                  UiDesktopKitPageMessage.PickedStarter({
                    title: starter.title,
                    prompt: starter.prompt,
                    mode: starter.mode
                  }),
                onToggleArtifactPane: () => UiDesktopKitPageMessage.ToggledArtifactInFrame(),
                activeBody:
                  activeThread !== null
                    ? h.div.class("dk-thread").children(
                        DesktopUserBubble(h, {
                          id: "frame-user",
                          attachmentLabel: "web/src/styles/base.css",
                          text:
                            model.frameLastPrompt ??
                            `In "${activeThread.title}", why did wheel scrolling freeze on /ui and how do we prevent body from becoming a competing scroll container?`
                        }),
                        DesktopAssistantTurn(h, {
                          id: "frame-asst",
                          children: [
                            DesktopThinkingDisclosure(h, {
                              id: "frame-think",
                              summary: model.thinkingStreaming
                                ? "Inspecting root viewport scroll containers..."
                                : "Thought for 1.8s · 2 CSS rules checked",
                              content:
                                "1. Computed styles show html (clientH: 713, scrollH: 3934) and body (clientH: 3934, scrollH: 3934) both set overflow-x: hidden.\n2. Per CSS Overflow spec, setting overflow-x: hidden forces overflow-y to compute to auto, turning body into a scroll container.\n3. Combined with body { overscroll-behavior: none }, wheel events are trapped inside body and cannot chain to html.",
                              open: model.thinkingOpen,
                              streaming: model.thinkingStreaming,
                              onToggle: () => UiDesktopKitPageMessage.ToggledThinking()
                            }),
                            DesktopToolCallDisclosure(h, {
                              id: "frame-tool",
                              name: "edit_file",
                              summary: "web/src/styles/base.css & globals.css",
                              status: "done",
                              durationMs: 42,
                              inputJson: JSON.stringify(
                                {
                                  path: "web/src/styles/base.css",
                                  change: "overflow-x: hidden -> overflow-x: clip"
                                },
                                null,
                                2
                              ),
                              outputText: "Updated html, :host and body to overflow-x: clip; removed body overscroll-behavior: none.",
                              open: model.toolOpen,
                              onToggle: () => UiDesktopKitPageMessage.ToggledToolCall()
                            }),
                            h.div.class("dk-assistant-prose").children(
                              "Replacing ",
                              h.code("overflow-x: hidden"),
                              " with ",
                              h.code("overflow-x: clip"),
                              " prevents the browser from turning ",
                              h.code("body"),
                              " into a secondary scroll container, while keeping horizontal overflow strictly clipped. Notice the fluid right-stop measure and asymmetric hover-reveal action bar below."
                            )
                          ],
                          actions: {
                            id: "frame-asst",
                            copied: model.msgCopied,
                            vote: model.msgVote,
                            meta:
                              model.msgRetryCount > 0
                                ? `Retries: ${model.msgRetryCount}`
                                : "2.1k tokens · 1.8s",
                            pinned: true,
                            onCopy: () => UiDesktopKitPageMessage.CopiedMessage(),
                            onRetry: () => UiDesktopKitPageMessage.RetriedMessage(),
                            onVote: (vote: DesktopFeedbackVote) =>
                              UiDesktopKitPageMessage.VotedMessage({ vote })
                          }
                        })
                      )
                    : null,
                composerSlot: OAComposer(h, {
                  key: "dk-embedded-composer",
                  props: {
                    placeholder:
                      model.mode === "code"
                        ? "Send a code prompt inside Desktop Frame..."
                        : model.mode === "cowork"
                          ? "Coordinate a cowork task..."
                          : "Reply in Desktop Frame...",
                    running: false,
                    editorEngine: "textarea",
                    controlSize: "xs",
                    compactNotch: false,
                    showContextStrip: false,
                    environmentLabel: "openagents/web",
                    branchLabel: "main",
                    testId: "dk-embedded-composer"
                  },
                  onEmit: (event) =>
                    event._tag === "Submitted"
                      ? UiDesktopKitPageMessage.FrameComposerSubmitted({ prompt: event.prompt })
                      : undefined
                })
              }),
              h.div.class("mt-4 flex flex-wrap items-center justify-between gap-3").children(
                Switch(h, {
                  checked: model.thinkingStreaming,
                  label: "Simulate streaming WorkingMark + ShimmerText",
                  testId: "dk-toggle-streaming",
                  onCheckedChange: (checked) =>
                    UiDesktopKitPageMessage.ToggledThinkingStreaming({ checked })
                }),
                h.div.class("flex items-center gap-2").children(
                  DesktopWorkingMark(h, {
                    label: model.thinkingStreaming ? "Streaming reasoning..." : "Idle ready",
                    streaming: model.thinkingStreaming
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    onClick: UiDesktopKitPageMessage.ClickedNewChat(),
                    children: "Preview Starter Grid"
                  })
                )
              )
            ),

            // 2. Versioned Artifact Split Pane (Preview / Diff / Raw)
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "02 · Artifacts & Diffs",
                "Versioned Artifact Pane (Preview / Diff / Raw)",
                "Ported from OpenDesktop ArtifactPane: switch between v1, v2, and v3 to compute live unified diffs with dual line-number gutters and +add / -del badges."
              ),
              DesktopArtifactPane(h, {
                title: "Root Viewport Scroll & Hairline Rules",
                filename: "web/src/styles/base.css",
                language: "CSS",
                versions: ARTIFACT_VERSIONS,
                activeVersion: model.artifactVersion,
                viewMode: model.artifactViewMode,
                copied: model.artifactCopied,
                saved: model.artifactSaved,
                onSelectVersion: (version) =>
                  UiDesktopKitPageMessage.SelectedArtifactVersion({ version }),
                onChangeViewMode: (mode: DesktopArtifactViewMode) =>
                  UiDesktopKitPageMessage.ChangedArtifactViewMode({ mode }),
                onCopy: () => UiDesktopKitPageMessage.CopiedArtifact(),
                onSave: () => UiDesktopKitPageMessage.SavedArtifact()
              })
            ),

            // 3. Spotlight Quick Entry + Command Palette (2-col grid)
            h.div.class("grid gap-6 lg:grid-cols-2").children(
              Card(h, { elevation: "secondary", className: "p-5" }).children(
                SectionHeader(
                  h,
                  "03 · Spotlight Window",
                  "Quick-Entry Floating Card",
                  "Ported from OpenDesktop quick.tsx: focus the input and press Tab to toggle Chat / Code mode, Enter to launch, or Esc to clear."
                ),
                DesktopQuickEntry(h, {
                  prompt: model.quickPrompt,
                  mode: model.quickMode,
                  lastSubmitted: model.quickLastSubmitted,
                  onInput: (value) => UiDesktopKitPageMessage.UpdatedQuickPrompt({ value }),
                  onToggleMode: () => UiDesktopKitPageMessage.ToggledQuickMode(),
                  onSubmit: () => UiDesktopKitPageMessage.SubmittedQuickPrompt(),
                  onClear: () => UiDesktopKitPageMessage.ClearedQuickPrompt()
                })
              ),
              Card(h, { elevation: "secondary", className: "p-5" }).children(
                SectionHeader(
                  h,
                  "04 · Keyboard Navigation",
                  "Command Palette (⌘K)",
                  "Ported from OpenDesktop CommandPalette: filter across Actions, Threads, and Outline headings using ArrowUp / ArrowDown / Enter."
                ),
                DesktopCommandPalette(h, {
                  query: model.paletteQuery,
                  selectedIndex: model.paletteIndex,
                  items: COMMAND_PALETTE_ITEMS,
                  lastTriggered: model.paletteLastTriggered,
                  onQueryChange: (query) => UiDesktopKitPageMessage.UpdatedPaletteQuery({ query }),
                  onMoveSelection: (index) =>
                    UiDesktopKitPageMessage.MovedPaletteSelection({ index }),
                  onSelect: (item) =>
                    UiDesktopKitPageMessage.TriggeredPaletteItem({ label: item.label })
                })
              )
            ),

            // 4. Find-in-Page Bar + Segmented Mode Standalone
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "05 · In-Page Search & Mode Switcher",
                "Find-in-Page Bar (⌘F) & Standalone Mode Control",
                "Ported from OpenDesktop FindBar: live substring matching with active-match highlight, Enter / Shift+Enter stepping, and Esc clear."
              ),
              h.div.class("mb-4 flex flex-wrap items-center justify-between gap-3").children(
                h.span.class("text-xs opacity-75").children("Synced workspace mode switcher:"),
                DesktopModeSegmented(h, {
                  value: model.mode,
                  testId: "dk-standalone-mode",
                  onChange: (mode: DesktopMode) => UiDesktopKitPageMessage.ChangedMode({ mode })
                })
              ),
              DesktopFindBar(h, {
                query: model.findQuery,
                activeIndex: model.findIndex,
                sampleText: FIND_SAMPLE_TEXT,
                onQueryChange: (query) => UiDesktopKitPageMessage.UpdatedFindQuery({ query }),
                onPrev: () => UiDesktopKitPageMessage.SteppedFindPrev(),
                onNext: () => UiDesktopKitPageMessage.SteppedFindNext(),
                onClear: () => UiDesktopKitPageMessage.ClearedFind()
              })
            ),

            // 5. Approval & AskUserQuestion Dock
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "06 · Agent Supervision",
                "Tool Approval & Clarification Question Dock",
                "Anchored permission card above the composer with explicit Deny / Allow once / Allow for session states alongside interactive structured clarifications."
              ),
              DesktopApprovalDock(h, {
                toolName: "run_command",
                command: "pnpm --dir web verify && git status --short",
                cwd: "~/work/openagents/web",
                risk: "medium",
                decision: model.approvalDecision,
                questionTitle: "Which visual surface should open by default in Desktop?",
                questionOptions: DEMO_QUESTION_OPTIONS,
                pickedOptionId: model.pickedQuestionId,
                onDecide: (decision) => UiDesktopKitPageMessage.DecidedApproval({ decision }),
                onPickOption: (id) => UiDesktopKitPageMessage.PickedQuestionOption({ id })
              })
            ),

            // 6. MCP Server Manager Panel
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "07 · Tooling & Extensions",
                "MCP Server Manager",
                "Ported from OpenDesktop McpModal: live status indicators, stdio/sse transport badges, per-server enable toggles, tool chips, and inline server registration."
              ),
              DesktopMcpPanel(h, {
                servers: model.mcpServers,
                showAddForm: model.mcpShowAddForm,
                draft: {
                  name: model.mcpDraftName,
                  transport: model.mcpDraftTransport,
                  target: model.mcpDraftTarget
                },
                onToggleServer: (id) => UiDesktopKitPageMessage.ToggledMcpServer({ id }),
                onRemoveServer: (id) => UiDesktopKitPageMessage.RemovedMcpServer({ id }),
                onToggleAddForm: () => UiDesktopKitPageMessage.ToggledMcpAddForm(),
                onChangeDraftName: (name) => UiDesktopKitPageMessage.ChangedMcpDraftName({ name }),
                onChangeDraftTransport: (transport: DesktopMcpTransport) =>
                  UiDesktopKitPageMessage.ChangedMcpDraftTransport({ transport }),
                onChangeDraftTarget: (target) =>
                  UiDesktopKitPageMessage.ChangedMcpDraftTarget({ target }),
                onSubmitDraft: () => UiDesktopKitPageMessage.SubmittedMcpDraft()
              })
            )
          )
      )
  }
})
