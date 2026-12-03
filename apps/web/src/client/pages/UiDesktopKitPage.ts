import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { UiThemeMode } from "@openagentsinc/ui/contracts"
import {
  DesktopActivityDots,
  DesktopApprovalDock,
  DesktopArtifactPane,
  DesktopAssistantTurn,
  DesktopBanner,
  DesktopButton,
  DesktopCommandPalette,
  DesktopComposerDock,
  DesktopDiffIndicator,
  DesktopFindBar,
  DesktopFrame,
  DesktopMcpPanel,
  DesktopModeSegmented,
  DesktopQuickEntry,
  DesktopSwitch,
  DesktopThinkingDisclosure,
  DesktopToolCallDisclosure,
  DesktopUsageMeter,
  DesktopUserBubble,
  DesktopWorkingMark,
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
} from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  SegmentedControl,
  Switch
} from "@openagentsinc/ui/primitives"
import { ThemeToggle } from "@openagentsinc/ui/tokens"

export const UiDesktopKitPageProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiDesktopKitPageProps = typeof UiDesktopKitPageProps.Type

export const UiDesktopKitPageEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiDesktopKitPageEvents = typeof UiDesktopKitPageEvents.Type

const DesktopModeSchema = Schema.Literals(["chat", "cowork", "code"])
const DesktopPaletteSchema = Schema.Literals(["ion", "warm"])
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
  projectId: Schema.optional(Schema.String),
  repoName: Schema.optional(Schema.String),
  unread: Schema.optional(Schema.Boolean),
  running: Schema.optional(Schema.Boolean),
  diffAdded: Schema.optional(Schema.Number),
  diffRemoved: Schema.optional(Schema.Number)
})

const DockAttachmentSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["file", "image"])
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
  windowActive: Schema.Boolean,
  sidebarCollapsed: Schema.Boolean,
  mode: DesktopModeSchema,
  activeProjectId: Schema.NullOr(Schema.String),
  threads: Schema.Array(ThreadRowSchema),
  activeThreadId: Schema.NullOr(Schema.String),
  showArtifactInFrame: Schema.Boolean,
  frameLastPrompt: Schema.NullOr(Schema.String),
  dockQueuedTurn: Schema.NullOr(Schema.String),
  dockQuoteText: Schema.NullOr(Schema.String),
  dockAttachments: Schema.Array(DockAttachmentSchema),
  thinkingOpen: Schema.Boolean,
  thinkingStreaming: Schema.Boolean,
  toolOpen: Schema.Boolean,
  msgCopied: Schema.Boolean,
  msgVote: FeedbackVoteSchema,
  msgRetryCount: Schema.Number,
  demoSwitchA: Schema.Boolean,
  demoSwitchB: Schema.Boolean,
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
  ToggledWindowActive: { checked: Schema.Boolean },
  ToggledSidebar: {},
  ChangedMode: { mode: DesktopModeSchema },
  ClickedNewChat: {},
  SelectedProject: { projectId: Schema.NullOr(Schema.String) },
  SelectedThread: { threadId: Schema.String },
  DeletedThread: { threadId: Schema.String },
  PickedStarter: { title: Schema.String, prompt: Schema.String, mode: DesktopModeSchema },
  ToggledArtifactInFrame: {},
  FrameComposerSubmitted: { prompt: Schema.String },
  DismissedDockQueued: {},
  DismissedDockQuote: {},
  RemovedDockAttachment: { id: Schema.String },
  ToggledThinking: {},
  ToggledThinkingStreaming: { checked: Schema.Boolean },
  ToggledToolCall: {},
  CopiedMessage: {},
  RetriedMessage: {},
  VotedMessage: { vote: FeedbackVoteSchema },
  ToggledDemoSwitchA: {},
  ToggledDemoSwitchB: {},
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
  { id: "oa-web", name: "openagents/web", color: "#257de0" },
  { id: "psionic", name: "psionic/kernels", color: "#10a122" },
  { id: "coax", name: "coax/compiler", color: "#785ee8" }
]

const INITIAL_THREADS: ReadonlyArray<DesktopThreadItem> = [
  {
    id: "t-scroll",
    title: "Exact decompiled CSS token & hairline port",
    group: "Today",
    mode: "code",
    projectId: "oa-web",
    repoName: "openagents/apps/web",
    running: true,
    diffAdded: 214,
    diffRemoved: 38
  },
  {
    id: "t-composer",
    title: "ProseMirror headless editor & dock chin",
    group: "Today",
    mode: "code",
    projectId: "oa-web",
    repoName: "openagents/apps/web",
    unread: true,
    diffAdded: 86,
    diffRemoved: 12
  },
  {
    id: "t-cowork",
    title: "Release checklist & workspace audit",
    group: "Yesterday",
    mode: "cowork",
    projectId: "coax",
    repoName: "openagents/coax"
  },
  {
    id: "t-metal",
    title: "FlashAttention Metal tile benchmark",
    group: "Previous 7 days",
    mode: "chat",
    projectId: "psionic",
    repoName: "openagents/psionic"
  }
]

const INITIAL_ATTACHMENTS = [
  { id: "att-css", label: "desktop-kit.css", kind: "file" as const },
  { id: "att-frame", label: "DesktopFrame.ts", kind: "file" as const }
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
    label: "Approximate prototype palette",
    timestamp: "10:14 AM",
    previewSummary: "Original prototype used flat docked sidebar, approximate hexes, and heavy terracotta fills on every button.",
    previewHighlights: ["Flat docked sidebar", "Single border width", "Uniform hover timing"],
    code: [
      ".dk-surface {",
      "  --dk-bg-sidebar: #f4f2ec;",
      "  --dk-accent: #c96442;",
      "  --dk-hairline: 1px;",
      "}",
      ".dk-sidebar {",
      "  width: 252px;",
      "  border-right: 1px solid var(--dk-border-subtle);",
      "}"
    ].join("\n")
  },
  {
    version: 2,
    label: "Verbatim 35-step gray & floating inset sidebar",
    timestamp: "1:36 PM",
    previewSummary: "Ports exact 35-step --gray-0..900 scale, CSS Color 5 relative alpha, floating 8px-inset sidebar card, and blue feathered focus halos.",
    previewHighlights: ["35-step gray ramp", "8px floating inset sidebar", "5-stop blue focus halo", "0.5px / 0.333px hairlines"],
    code: [
      ".dk-surface {",
      "  --dk-gray-0: #ffffff;",
      "  --dk-gray-900: #0b0b0b;",
      "  --dk-alpha-2: hsl(from var(--dk-neutral-900) h s l / 10%);",
      "  --dk-fill-accent: #257de0;",
      "  --dk-ring-hairline: 0.5px;",
      "}",
      ".dk-dframe-sidebar {",
      "  position: absolute;",
      "  inset-block: 8px;",
      "  inset-inline-start: 8px;",
      "  width: 276px;",
      "  border-radius: 8px;",
      "  box-shadow: var(--dk-df-shadow-card);",
      "}"
    ].join("\n")
  },
  {
    version: 3,
    label: "Add asymmetric hover & window-inactive dimming",
    timestamp: "1:44 PM",
    previewSummary: "Adds exact 100ms-delayed 120ms MessageActions entrance + 60ms crisp exit, .df-fade-truncate alpha masks, and native background-window dimming.",
    previewHighlights: ["100ms in / 60ms out reveal", ".df-fade-truncate mask", "Window-inactive ink dimming"],
    code: [
      ".dk-msg-actions {",
      "  opacity: 0;",
      "  transition: opacity 60ms cubic-bezier(.32, .72, 0, 1) 0s;",
      "}",
      ".dk-message-row:hover .dk-msg-actions {",
      "  opacity: 1;",
      "  transition: opacity .12s cubic-bezier(.32, .72, 0, 1) .1s;",
      "}",
      ".dk-fade-truncate {",
      "  mask-image: linear-gradient(90deg, #000 calc(100% - 12px), #0000);",
      "}"
    ].join("\n")
  }
]

const COMMAND_PALETTE_ITEMS: ReadonlyArray<DesktopCommandItem> = [
  { id: "new-chat", group: "Actions", label: "New conversation", shortcut: "⌘N", icon: "square-pen" },
  { id: "toggle-sidebar", group: "Actions", label: "Toggle floating sidebar", shortcut: "⌘B", icon: "panel-left" },
  { id: "open-artifact", group: "Actions", label: "Toggle artifact split pane", shortcut: "⌘\\", icon: "columns" },
  { id: "switch-code", group: "Actions", label: "Switch to Code mode", shortcut: "⌘3", icon: "code" },
  { id: "thread-scroll", group: "Threads", label: "Exact decompiled CSS token & hairline port", subtitle: "Today · Code", icon: "git-branch" },
  { id: "thread-composer", group: "Threads", label: "ProseMirror headless editor & dock chin", subtitle: "Today · Code", icon: "git-branch" },
  { id: "outline-tokens", group: "Outline", label: "01 · Floating Inset Frame & Pill Switcher", icon: "monitor" },
  { id: "outline-primitives", group: "Outline", label: "02 · Atomic Controls, Banners & Meters", icon: "sliders" }
]

const FIND_SAMPLE_TEXT =
  "Desktop Kit renders 35-step neutral ramps, Retina 0.5px hairlines, floating 8px-inset sidebar cards, 100ms-delayed asymmetric hover-reveal message actions, and fluid right-stop prose. Every Desktop Kit primitive is built in pure effect/ui with zero React overhead."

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
    id: "ion",
    label: "Ion 35-Step Surface Scale (Default)",
    hint: "Floating 8px-inset sidebar card, #191919/#1f1f1f dark micro-steps, blue #257de0 focus halos."
  },
  {
    id: "warm",
    label: "Warm Paper Editorial Palette",
    hint: "Verbatim HSL warm parchment (#FAF9F5 / #F5F4ED) and warm charcoal (#262624 / #1F1E1D)."
  },
  {
    id: "adaptive",
    label: "Follow Workspace Mode",
    hint: "Warm Paper in Chat/Cowork, Ion precision surfaces in Code mode."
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
    palette: "ion" as const,
    density: "default" as const,
    windowActive: true,
    sidebarCollapsed: false,
    mode: "code" as const,
    activeProjectId: null,
    threads: INITIAL_THREADS,
    activeThreadId: "t-scroll",
    showArtifactInFrame: true,
    frameLastPrompt: null,
    dockQueuedTurn: "Run pnpm check:ui and capture light/dark screenshots",
    dockQuoteText: "box-shadow: inset 0 0 0 var(--dk-ring-inner) var(--dk-ring-color), var(--dk-shadow-popover);",
    dockAttachments: INITIAL_ATTACHMENTS,
    thinkingOpen: true,
    thinkingStreaming: false,
    toolOpen: true,
    msgCopied: false,
    msgVote: "none" as const,
    msgRetryCount: 0,
    demoSwitchA: true,
    demoSwitchB: false,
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
    pickedQuestionId: "ion",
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
    ToggledWindowActive: ($, { checked }) => $.evolve({ windowActive: checked }),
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
        activeThreadId:
          $.model.activeThreadId === threadId ? (remaining[0]?.id ?? null) : $.model.activeThreadId
      })
    },
    PickedStarter: ($, { title, prompt, mode }) => {
      const id = `t-starter-${$.model.threads.length + 1}`
      return $.evolve({
        mode,
        activeThreadId: id,
        frameLastPrompt: prompt,
        threads: [{ id, title, group: "Today" as const, mode, repoName: "openagents/apps/web" }, ...$.model.threads]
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
            mode: $.model.mode,
            repoName: "openagents/apps/web"
          },
          ...$.model.threads
        ]
      })
    },
    DismissedDockQueued: ($) => $.evolve({ dockQueuedTurn: null }),
    DismissedDockQuote: ($) => $.evolve({ dockQuoteText: null }),
    RemovedDockAttachment: ($, { id }) =>
      $.evolve({ dockAttachments: $.model.dockAttachments.filter((a) => a.id !== id) }),
    ToggledThinking: ($) => $.evolve({ thinkingOpen: !$.model.thinkingOpen }),
    ToggledThinkingStreaming: ($, { checked }) => $.evolve({ thinkingStreaming: checked }),
    ToggledToolCall: ($) => $.evolve({ toolOpen: !$.model.toolOpen }),
    CopiedMessage: ($) => $.evolve({ msgCopied: !$.model.msgCopied }),
    RetriedMessage: ($) => $.evolve({ msgRetryCount: $.model.msgRetryCount + 1 }),
    VotedMessage: ($, { vote }) => $.evolve({ msgVote: vote }),
    ToggledDemoSwitchA: ($) => $.evolve({ demoSwitchA: !$.model.demoSwitchA }),
    ToggledDemoSwitchB: ($) => $.evolve({ demoSwitchB: !$.model.demoSwitchB }),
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
        // Hero Header
        h.div.class("flex flex-wrap items-center justify-between gap-4 border-b border-default pb-6").children(
          h.div.children(
            h.div.class("mb-2 flex flex-wrap items-center gap-2").children(
              Badge(h, { color: "info", variant: "soft", pill: true, children: "Desktop Kit" }),
              Badge(h, { color: "success", variant: "outline", pill: true, children: "Decompiled CSS Spec" }),
              Badge(h, { color: "secondary", variant: "outline", pill: true, children: "Pure Effect UI" })
            ),
            h.h1.class("heading-xl text-primary").children("OpenAgents Desktop Kit"),
            h.p.class("mt-1 max-w-2xl text-sm text-secondary").children(
              "Pixel-accurate pure Effect UI port of the decompiled desktop CSS system: 35-step gray ramp, CSS Color 5 relative alpha, floating 8px-inset sidebar card, full-pill Chat/Cowork/Code switcher, 100ms-delayed asymmetric hover actions, borderless TurnStatus steps, ChatComposerDock + Chin, and Epitaxy FileDiff workbench."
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

        // Live Token, Density & Window-Focus Controls Bar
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
                    { value: "ion", label: "Ion (35-Step)" },
                    { value: "warm", label: "Warm Paper" }
                  ],
                  onChange: (value) =>
                    value === "ion" || value === "warm"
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
            Switch(h, {
              checked: model.windowActive,
              label: "Window active",
              testId: "dk-window-active-toggle",
              onCheckedChange: (checked) =>
                UiDesktopKitPageMessage.ToggledWindowActive({ checked })
            })
          )
        ),

        // Scoped Desktop Kit Surface
        h.div
          .class("dk-surface space-y-6")
          .attrs({
            "data-dk-theme": theme,
            "data-dk-palette": model.palette,
            "data-dk-density": model.density,
            "data-window-active": model.windowActive ? "true" : "false",
            "data-testid": "dk-surface"
          })
          .children(
            // 01. Desktop Frame + Floating Inset Sidebar + Pill Mode Switcher + ChatComposerDock
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "01 · Shell & Transcript",
                "Floating Inset Sidebar, Pill Mode Switcher, TurnStatus & Composer Dock",
                "Floating 8px-inset sidebar card collapses into a top-left inline cluster beside traffic lights. Switch Code ↔ Chat/Cowork to see repo-grouped trees with blue unread dots and staggered 3-dot activity indicators."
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
                          attachmentLabel: "packages/ui/styles/desktop-kit.css",
                          text:
                            model.frameLastPrompt ??
                            `In "${activeThread.title}", port the exact 35-step gray ramp, floating 8px-inset sidebar card, and 100ms-delayed hover message actions from the decompiled CSS.`
                        }),
                        DesktopAssistantTurn(h, {
                          id: "frame-asst",
                          children: [
                            h.div.key("turn-status-stack").class("dk-turn-status").children(
                              DesktopThinkingDisclosure(h, {
                                id: "frame-think",
                                summary: model.thinkingStreaming
                                  ? "Extracting verbatim surface tokens and dframe shadow stacks..."
                                  : "Thought for 2.1s · Verified 35 gray micro-steps & 6 keyframes",
                                content:
                                  "1. Extracted exact --gray-0..900 micro-steps, CSS Color 5 relative alpha scale, and 0.5px/0.333px Retina hairline math.\n2. Replaced flat docked sidebar with floating 8px-inset card (border-radius: 8px, --df-shadow-card) + collapsed inline top-left cluster.\n3. Applied 100ms entrance delay / 60ms crisp exit on MessageActions and borderless TurnStatus timeline steps.",
                                open: model.thinkingOpen,
                                streaming: model.thinkingStreaming,
                                onToggle: () => UiDesktopKitPageMessage.ToggledThinking()
                              }),
                              DesktopToolCallDisclosure(h, {
                                id: "frame-tool",
                                name: "write_file",
                                summary: "packages/ui/styles/desktop-kit.css",
                                status: "done",
                                durationMs: 38,
                                diffAdded: 214,
                                diffRemoved: 38,
                                inputJson: JSON.stringify(
                                  {
                                    path: "packages/ui/styles/desktop-kit.css",
                                    tokens: ["35-step gray", "alpha-0..7", "df-shadow-card", "focus-halo-steps"]
                                  },
                                  null,
                                  2
                                ),
                                outputText: "Wrote verbatim token ramp, floating inset sidebar geometry, and asymmetric hover states.",
                                open: model.toolOpen,
                                onToggle: () => UiDesktopKitPageMessage.ToggledToolCall()
                              })
                            ),
                            h.div.class("dk-response-prose").children(
                              "Ported the exact ",
                              h.code("35-step gray ramp"),
                              ", floating ",
                              h.code("8px"),
                              "-inset sidebar card, full-pill ",
                              h.code("Chat / Cowork / Code"),
                              " switcher, fluid right-stop measure ",
                              h.code("clamp(0px, (100% - 384px) * 0.175, 56px)"),
                              ", and asymmetric hover-reveal action bar below."
                            )
                          ],
                          actions: {
                            id: "frame-asst",
                            copied: model.msgCopied,
                            vote: model.msgVote,
                            meta:
                              model.msgRetryCount > 0
                                ? `Retries: ${model.msgRetryCount}`
                                : "2.4k tok · 2.1s",
                            alwaysVisible: true,
                            onCopy: () => UiDesktopKitPageMessage.CopiedMessage(),
                            onRetry: () => UiDesktopKitPageMessage.RetriedMessage(),
                            onVote: (vote: DesktopFeedbackVote) =>
                              UiDesktopKitPageMessage.VotedMessage({ vote })
                          }
                        })
                      )
                    : null,
                composerSlot: DesktopComposerDock(h, {
                  notice: null,
                  queuedTurn: model.dockQueuedTurn,
                  quoteText: model.dockQuoteText,
                  attachments: model.dockAttachments,
                  workspaceLabel: "openagents/apps/web",
                  branchLabel: "main",
                  diffAdded: 214,
                  diffRemoved: 38,
                  onDismissQueued: () => UiDesktopKitPageMessage.DismissedDockQueued(),
                  onDismissQuote: () => UiDesktopKitPageMessage.DismissedDockQuote(),
                  onRemoveAttachment: (id) => UiDesktopKitPageMessage.RemovedDockAttachment({ id }),
                  composerCard: OAComposer(h, {
                    key: "dk-embedded-composer",
                    props: {
                      placeholder:
                        model.mode === "code"
                          ? "Reply in Code mode (@file, /plan, !bash)..."
                          : model.mode === "cowork"
                            ? "Coordinate a cowork task..."
                            : "Message OpenAgents...",
                      running: false,
                      editorEngine: "textarea",
                      controlSize: "xs",
                      compactNotch: false,
                      showContextStrip: false,
                      environmentLabel: "openagents/apps/web",
                      branchLabel: "main",
                      testId: "dk-embedded-composer"
                    },
                    onEmit: (event) =>
                      event._tag === "Submitted"
                        ? UiDesktopKitPageMessage.FrameComposerSubmitted({ prompt: event.prompt })
                        : undefined
                  })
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
                h.div.class("flex items-center gap-3").children(
                  DesktopWorkingMark(h, {
                    label: model.thinkingStreaming ? "Reasoning about layout..." : "Idle ready",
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

            // 02. Exact Atomic & Molecule Primitives Catalog
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "02 · Atomic & Molecule Catalog",
                "Buttons, Switches, Badges, Banners, Activity Dots & Usage Meters",
                "Exact primary (#191919 / #efefef), secondary alpha-ring, ghost, clay brand CTA (#ba5b3c / #d97757), danger, 20px switch tracks, staggered 3-dot pulses, and usage meters."
              ),
              h.div.class("grid gap-5 lg:grid-cols-2").children(
                // Left column: Buttons, ButtonGroup, Switches, Badges
                h.div.class("dk-surface-card flex flex-col gap-4").children(
                  h.div.class("flex flex-wrap items-center gap-2").children(
                    DesktopButton(h, { variant: "primary", children: "Primary" }),
                    DesktopButton(h, { variant: "secondary", shortcut: "⌘K", children: "Secondary" }),
                    DesktopButton(h, { variant: "ghost", children: "Ghost" }),
                    DesktopButton(h, { variant: "brand", children: [Icon(h, { name: "arrow-up", size: 13 }), h.span("Send")] }),
                    DesktopButton(h, { variant: "danger", children: "Deny" }),
                    DesktopButton(h, { variant: "secondary", disabled: true, children: "Disabled" })
                  ),
                  h.div.class("flex flex-wrap items-center gap-3").children(
                    h.div.class("dk-btn-group").children(
                      DesktopButton(h, { variant: "secondary", size: "sm", children: "Commit" }),
                      DesktopButton(h, { variant: "secondary", size: "sm", iconOnly: true, ariaLabel: "More commit actions", children: Icon(h, { name: "chevron-down", size: 13 }) })
                    ),
                    DesktopSwitch(h, {
                      checked: model.demoSwitchA,
                      label: "Extended thinking",
                      testId: "dk-demo-switch-a",
                      onToggle: () => UiDesktopKitPageMessage.ToggledDemoSwitchA()
                    }),
                    DesktopSwitch(h, {
                      checked: model.demoSwitchB,
                      label: "Auto-approve reads",
                      testId: "dk-demo-switch-b",
                      onToggle: () => UiDesktopKitPageMessage.ToggledDemoSwitchB()
                    })
                  ),
                  h.div.class("flex flex-wrap items-center gap-2").children(
                    h.span.class("dk-badge").children("Local"),
                    h.span.class("dk-badge dk-badge--accent").children("Beta"),
                    h.span.class("dk-badge dk-badge--pro").children("Pro"),
                    h.span.class("dk-badge dk-badge--success").children("Connected"),
                    h.span.class("dk-badge dk-badge--warning").children("Sandboxed"),
                    h.span.class("dk-badge dk-badge--danger").children("Denied"),
                    DesktopDiffIndicator(h, 214, 38, "dk-demo-diff-ind"),
                    DesktopActivityDots(h, "md")
                  )
                ),
                // Right column: Banners & Usage Meters
                h.div.class("dk-surface-card flex flex-col gap-3").children(
                  DesktopBanner(h, {
                    tone: "accent",
                    icon: "info",
                    title: "Retina hairline scaling active",
                    description: "1px @1x · 0.5px @2x · 0.333px @3x via CSS min-resolution media queries."
                  }),
                  DesktopBanner(h, {
                    tone: "warning",
                    icon: "warning",
                    title: "Local worktree has 4 modified files",
                    description: "Review diffs before pushing to origin/main."
                  }),
                  DesktopUsageMeter(h, {
                    label: "Session context window",
                    valueLabel: "42k / 200k",
                    percent: 21,
                    tone: "accent",
                    testId: "dk-meter-context"
                  }),
                  DesktopUsageMeter(h, {
                    label: "Weekly usage quota",
                    valueLabel: "68%",
                    percent: 68,
                    tone: "clay",
                    testId: "dk-meter-quota"
                  })
                )
              )
            ),

            // 03. Epitaxy Split Pane & Versioned FileDiff Workbench
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "03 · Artifacts & FileDiff",
                "Epitaxy Split Pane & Versioned Diff Workbench (Preview / Diff / Raw)",
                "Switch between v1, v2, and v3 to inspect exact git-added (#1e9e3c / #32d74b) and git-removed (#cd2054 / #ff2c56) wash bands with 40% border accents."
              ),
              DesktopArtifactPane(h, {
                title: "Decompiled Token Ramp & Floating Sidebar",
                filename: "packages/ui/styles/desktop-kit.css",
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

            // 04 & 05. Quick Entry & Command Palette
            h.div.class("grid gap-6 lg:grid-cols-2").children(
              Card(h, { elevation: "secondary", className: "p-5" }).children(
                SectionHeader(
                  h,
                  "04 · Floating Window",
                  "Quick-Entry Spotlight Card",
                  "Elevated with exact --df-shadow-pop and terracotta Clay Send button. Press Tab to toggle Chat / Code mode, Enter to submit, or Esc to clear."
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
                  "05 · Keyboard Navigation",
                  "Command Palette (⌘K) with Conversation Outline",
                  "Filter across Actions, Threads, and Conversation Outline headings using ArrowUp / ArrowDown / Enter."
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

            // 06. Find-in-Page Floating Pill & Mode Switcher
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "06 · In-Page Overlay",
                "Find-in-Page Floating Pill (⌘F) & Synced Pill Mode Switcher",
                "Compact 40px lifted pill (--df-shadow-lifted) with live match counter, blue active match highlight, and Enter / Shift+Enter stepping."
              ),
              h.div.class("mb-4 flex flex-wrap items-center justify-between gap-3").children(
                h.span.class("text-xs opacity-75").children("Synced .df-app-switch pill control:"),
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

            // 07. Approval & AskUserQuestion Dock
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "07 · Agent Supervision",
                "Approval Card & AskUserQuestion Dock",
                "Double-ring elevated cards anchored above the composer with Deny / Allow once / Allow for session states and structured single-choice clarifications."
              ),
              DesktopApprovalDock(h, {
                toolName: "run_command",
                command: "pnpm --dir apps/web verify && git status --short",
                cwd: "~/work/openagents/apps/web",
                risk: "medium",
                decision: model.approvalDecision,
                questionTitle: "Which surface palette should open by default in Desktop?",
                questionOptions: DEMO_QUESTION_OPTIONS,
                pickedOptionId: model.pickedQuestionId,
                onDecide: (decision) => UiDesktopKitPageMessage.DecidedApproval({ decision }),
                onPickOption: (id) => UiDesktopKitPageMessage.PickedQuestionOption({ id })
              })
            ),

            // 08. MCP Server Manager
            Card(h, { elevation: "secondary", className: "p-5" }).children(
              SectionHeader(
                h,
                "08 · Extensions & Developer Settings",
                "MCP Server Registry",
                "Surface cards with 20px switch tracks, connected git-green / offline status dots, transport badges, tool chips, and inline server registration."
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
