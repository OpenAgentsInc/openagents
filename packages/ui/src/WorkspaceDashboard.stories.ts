import { control, defineStories } from "./library/story.ts"
import { OAComposer } from "./ai/OAComposer.ts"
import { SidebarTeamSwitcher } from "./Sidebar.ts"
import {
  type DashboardProjectItem,
  type DashboardQueueItem,
  type DashboardQuickAction,
  WorkspaceDashboard
} from "./WorkspaceDashboard.ts"

const STORY_MODELS = [
  { id: "psionic/qwen-4", label: "Psionic Qwen 4 Abliterated", provider: "OpenAgents", providerIcon: "sparkles" as const }
]

const STORY_TEAMS = [
  { id: "team_openagents", label: "OpenAgents" },
  { id: "team_psionic", label: "Psionic Labs" }
]

const WELCOME_QUICK_ACTIONS: ReadonlyArray<DashboardQuickAction> = [
  { id: "github", label: "Connect GitHub repo", icon: "git-branch", href: "/api/auth/github/connect" },
  { id: "local", label: "Run locally", icon: "laptop", href: "/download" },
  { id: "credits", label: "Add credits", icon: "plus", href: "/pricing" },
  { id: "slack", label: "Connect Slack", icon: "message-square", prompt: "Help me connect Slack to my workspace" }
]

const NEW_MEMBER_ITEMS: ReadonlyArray<DashboardQueueItem> = [
  {
    id: "connect-github",
    title: "Connect a GitHub repository",
    project: "Setup",
    reason: "first project",
    age: "now",
    icon: "git-branch",
    cardKind: "setup",
    promptLabel: "GitHub",
    promptBody:
      "Link a repository so agents can read code, run checks in sandboxes, and open draft PRs.",
    actions: [
      { label: "Connect GitHub", href: "/api/auth/github/connect", primary: true },
      { label: "Start blank chat", href: "/chat" },
      { label: "Skip" }
    ]
  },
  {
    id: "setup-compute",
    title: "Run locally or add credits",
    project: "Compute",
    reason: "$0 local",
    age: "now",
    icon: "laptop",
    cardKind: "setup",
    promptLabel: "Execution",
    promptBody:
      "Install OpenAgents Desktop for $0 local models on your machine, or add prepaid credits for cloud sandboxes.",
    actions: [
      { label: "Download Desktop", href: "/download", primary: true },
      { label: "Add credits", href: "/pricing" },
      { label: "Later" }
    ]
  },
  {
    id: "connect-slack",
    title: "Connect Slack for your team",
    project: "Team",
    reason: "optional",
    age: "now",
    icon: "message-square",
    cardKind: "decision",
    promptBody:
      "Add @OpenAgents to Slack channels so teammates can steer threads together with shared credits and approvals.",
    actions: [
      { label: "Connect Slack", primary: true },
      { label: "Not now" }
    ]
  }
]

const ACTIVE_QUEUE_ITEMS: ReadonlyArray<DashboardQueueItem> = [
  {
    id: "pricing-tests",
    title: "Pricing verification suite",
    project: "OpenAgents",
    reason: "needs your ok",
    age: "3m",
    icon: "terminal",
    cardKind: "command",
    command: "pnpm --dir apps/web test --filter PricingRoutes",
    commandCaption: "Runs the pricing and credits verification suite, about 2 minutes.",
    actions: [
      { label: "Approve", primary: true },
      { label: "Always allow" },
      { label: "Decline" },
      { label: "Reply", icon: "corner-down-left" },
      { label: "Open chat", href: "/chat" }
    ]
  },
  {
    id: "release-notes",
    title: "Release notes for v1.0",
    project: "OpenAgents",
    reason: "asked a question",
    age: "7m",
    icon: "file-text",
    cardKind: "question",
    promptLabel: "Release notes",
    promptBody: "Group the release notes by feature or by kind of fix?",
    actions: [
      { label: "By feature", primary: true },
      { label: "By kind of fix" },
      { label: "One flat list" },
      { label: "Open chat", href: "/chat" }
    ]
  },
  {
    id: "hero-copy",
    title: "Pick the landing hero copy",
    project: "Marketing",
    reason: "decision",
    age: "12m",
    icon: "sparkles",
    cardKind: "decision",
    promptBody:
      "One opens with the workspace view. The other starts with open frontier intelligence.",
    actions: [
      { label: "Open with workspace", primary: true },
      { label: "Start with thesis" },
      { label: "Reply", icon: "corner-down-left" },
      { label: "Open chat", href: "/chat" }
    ]
  },
  {
    id: "slack-proxy-pr",
    title: "Review the Slack proxy fix",
    project: "Pro",
    reason: "PR ready",
    age: "24m",
    icon: "git-pull-request",
    cardKind: "pr",
    command: "apps/web/src/server/slack/SlackCredentialProxy.ts  +48  -12",
    commandCaption: "All 14 policy and zero-secret proxy checks passed.",
    actions: [
      { label: "Approve PR", primary: true },
      { label: "Request changes" },
      { label: "Open chat", href: "/chat" }
    ]
  }
]

const ACTIVE_PROJECTS: ReadonlyArray<DashboardProjectItem> = [
  { id: "core", name: "OpenAgents Core", group: "team", icon: "layers", running: 1, age: "2m" },
  { id: "slack", name: "Slack Agent", group: "team", icon: "message-square", age: "47m", needsAttention: true },
  { id: "psionic", name: "Psionic Qwen 4 Abliterated", group: "personal", icon: "zap", running: 1, age: "4m", needsAttention: true },
  { id: "infra", name: "Infra", group: "personal", icon: "shield", age: "1h", needsAttention: true }
]

const ALL_CLEAR_PROJECTS: ReadonlyArray<DashboardProjectItem> = [
  { id: "core", name: "openagents", group: "personal", icon: "git-branch", age: "12m" }
]

export default defineStories({
  group: "Screens",
  title: "WorkspaceDashboard",
  covers: ["WorkspaceDashboard", "DashboardActionCard"],
  status: "draft",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-warn",
    "--oa-sem-ok"
  ],
  layout: "fill",
  args: {
    variant: control.select(["welcome", "new-member", "all-clear", "active-queue"], "welcome"),
    sidebarOpen: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const isWelcome = args.variant === "welcome"
    const isNew = args.variant === "new-member"
    const isClear = args.variant === "all-clear"
    const items = isWelcome ? [] : isNew ? NEW_MEMBER_ITEMS : isClear ? [] : ACTIVE_QUEUE_ITEMS
    const projects = isWelcome || isNew ? [] : isClear ? ALL_CLEAR_PROJECTS : ACTIVE_PROJECTS

    const composer = OAComposer(h, {
      key: `${ctx.key}/${args.variant}/composer`,
      props: {
        editorEngine: "prosemirror",
        models: STORY_MODELS,
        model: "psionic/qwen-4",
        showModeSwitcher: false,
        showVoice: false,
        openagentsMode: "cloud",
        controlSize: "sm",
        showContextStrip: false,
        allowMultiModel: false,
        placeholder: isWelcome
          ? "What are you trying to accomplish?"
          : "Ask OpenAgents anything…",
        testId: "dashboard-oa-composer"
      },
      onEmit: {
        Submitted: ({ prompt }) => ctx.action("Submitted", prompt),
        SubmittedMultiModel: () => undefined,
        RequestedTargetHandoff: () => undefined,
        ChangedDraft: () => undefined,
        Stopped: () => undefined,
        ChangedModel: () => undefined,
        ChangedEffort: () => undefined,
        ChangedRuntimeMode: () => undefined,
        ChangedOpenAgentsMode: () => undefined,
        ChangedDispatchMode: () => undefined,
        RequestedSendQueuedNow: () => undefined,
        RequestedRemoveQueued: () => undefined,
        SavedQueuedEdit: () => undefined,
        ExecutedSlashCommand: () => undefined,
        UpdatedStashEntries: () => undefined,
        RequestedOpenEnvironments: () => undefined,
        RequestedIngestUrl: () => undefined,
        ToggledDictation: () => undefined,
        ToggledLiveVoice: () => undefined,
        StoppedVoice: () => undefined
      }
    })

    return h.div.attrs({ "data-words": "skip" }).children(
      WorkspaceDashboard(h, {
        layout: isWelcome ? "welcome" : "briefing",
        greetingLead: isWelcome || isNew ? "Welcome" : "Good afternoon,",
        greetingName: "Chris",
        summaryLead: isWelcome
          ? "Let's get started."
          : isNew
            ? "Your workspace is empty and ready."
            : isClear
              ? "Checked across your projects and machines."
              : "Checked across your projects, PRs, and machines.",
        summaryCountLine: isWelcome
          ? ""
          : isNew
            ? "Three quick steps to get your first agent running."
            : isClear
              ? "Nothing needs your attention right now."
              : "Four things are ready for you.",
        sidebarOpen: args.sidebarOpen,
        activeNav: "home",
        selectedItemId: items[0]?.id,
        queueItems: items,
        projects,
        creditsLabel: isWelcome || isNew ? "$0.00" : "$24.50",
        ...(isWelcome ? { quickActions: WELCOME_QUICK_ACTIONS } : {}),
        teamSwitcher: SidebarTeamSwitcher(h, {
          key: `${ctx.key}/${args.variant}/team`,
          teams: STORY_TEAMS,
          activeTeamId: isWelcome || isNew ? null : "team_openagents",
          onPickTeam: (teamId) => ctx.action("Team", teamId ?? "personal"),
          onAction: (action) => ctx.action("TeamAction", action),
          testId: "dashboard-team-switcher"
        }),
        emptyCard: {
          title: "All clear",
          body: "No approvals, questions, or PRs waiting on you right now.",
          primaryLabel: "Start a chat",
          primaryHref: "/chat",
          secondaryLabel: "Connect repository",
          secondaryHref: "/api/auth/github/connect"
        },
        composer,
        onToggleSidebar: ctx.set("sidebarOpen", !args.sidebarOpen),
        onOpenCommandPalette: ctx.action("CommandPalette", "open"),
        onSelectItem: (id) => ctx.action(`Selected:${id}`),
        onResolveItem: (id, outcome) => ctx.action(`Resolved:${id}:${outcome}`),
        onTriggerQuickAction: (action) => ctx.action(`QuickAction:${action.id}`)
      })
    )
  },
  stories: {
    Welcome: {
      args: { variant: "welcome", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dashboard-quick-actions")).toExist()
    },
    NewMember: {
      args: { variant: "new-member", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.text("Connect a GitHub repository")).toExist()
    },
    AllClear: {
      args: { variant: "all-clear", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dashboard-empty-card")).toExist()
    },
    ActiveQueue: {
      args: { variant: "active-queue", sidebarOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.text("Pricing verification suite")).toExist()
    },
    SidebarCollapsed: {
      args: { variant: "welcome", sidebarOpen: false },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dashboard-sidebar-toggle")).toExist()
    }
  },
  budget: { words: 0 }
})
