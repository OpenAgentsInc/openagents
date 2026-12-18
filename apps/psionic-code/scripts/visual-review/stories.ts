/**
 * Shared Visual Review Story Catalog for Psionic Code v0.2.
 *
 * Mounts every real OpenTUI renderable and modal from `src/tui/` with rich,
 * deterministic local-Psionic fixtures (zero live LLM calls, zero disk writes).
 * Consumed by both:
 *  - `scripts/tui-review-gallery.ts` (static true-color HTML Admin Review Workbench)
 *  - `scripts/tui-storybook.ts` (live interactive Terminal Storybook)
 */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core"
import { calculateContextBreakdown } from "../../src/chat/contextBreakdown.ts"
import type { AvailableModelOption, ChatMessage } from "../../src/chat/provider.ts"
import type { SubagentRecord } from "../../src/chat/subagent.ts"
import type { SavedSessionSummary } from "../../src/chat/transcript.ts"
import type { CommandDescriptor } from "../../src/contracts/command.ts"
import type { AgentId, SessionId } from "../../src/contracts/ids.ts"
import type { PermissionRule } from "../../src/contracts/permission.ts"
import type { HookDefinition } from "../../src/hooks/schema.ts"
import type { McpServerState } from "../../src/mcp/client.ts"
import type { DoctorReport } from "../../src/modes/doctorCli.ts"
import { ApprovalQueueController, renderApprovalPanel } from "../../src/tui/approvalPanel.ts"
import { renderAutocompletePopup, type AutocompleteItem } from "../../src/tui/autocomplete.ts"
import { createBtwModalDescriptor, renderBtwModal } from "../../src/tui/btwModal.ts"
import { createContextModalDescriptor, renderContextModal } from "../../src/tui/contextModal.ts"
import { createCopyPickerModalDescriptor, renderCopyPickerModal } from "../../src/tui/copyPicker.ts"
import {
  buildInlineDiffFromToolArgs,
  createDiffBlockRenderable
} from "../../src/tui/diff.ts"
import { createDiffModalDescriptor, renderDiffModal } from "../../src/tui/diffModal.ts"
import { createDoctorModalDescriptor, renderDoctorModal } from "../../src/tui/doctorModal.ts"
import {
  createElicitationModalDescriptor,
  renderElicitationModal
} from "../../src/tui/elicitationModal.ts"
import {
  createHelpModalDescriptor,
  createShortcutOverlayDescriptor,
  renderHelpModal,
  renderShortcutOverlay
} from "../../src/tui/helpOverlay.ts"
import {
  createConfigModalDescriptor,
  createModelPickerModalDescriptor,
  renderConfigModal,
  renderInteractivePicker
} from "../../src/tui/interactivePickers.ts"
import {
  buildContextWindowMeterStyledText,
  buildFooterLeftStyledText,
  buildPermissionModePillStyledText,
  formatContextWindowMeter,
  getComposerChromeStyle
} from "../../src/tui/layout.ts"
import { createPsionicMarkdownRenderable } from "../../src/tui/markdown.ts"
import {
  createMcpManagerModalDescriptor,
  renderMcpManagerModal,
  type McpManagerLike
} from "../../src/tui/mcpManagerModal.ts"
import type { ModalKeyInput } from "../../src/tui/modalPrimitives.ts"
import { createAgentsModalDescriptor, renderAgentsModal } from "../../src/tui/modals/agentsModal.ts"
import { createExportModalDescriptor, renderExportModal } from "../../src/tui/modals/exportModal.ts"
import { createHooksModalDescriptor, renderHooksModal } from "../../src/tui/modals/hooksModal.ts"
import { createMemoryModalDescriptor, renderMemoryModal } from "../../src/tui/modals/memoryModal.ts"
import {
  createModelUpgradeModalDescriptor,
  renderModelUpgradeModal
} from "../../src/tui/modals/modelUpgradeModal.ts"
import {
  createModelsManagerModalDescriptor,
  renderModelsManagerModal
} from "../../src/tui/modals/modelsManagerModal.ts"
import {
  OnboardingWizardController,
  collectTerminalCompatibilityReport,
  renderOnboardingWizard
} from "../../src/modes/setupCli.ts"
import {
  MISTRAL_5_NANO_MODEL_PACK,
  PQ4A_MODEL_PACK,
  buildPlannedPack,
  planFirstRunLocalPack
} from "@openagentsinc/agent/sidecars/modelPacks.ts"
import { MISTRAL_5_NANO_MXFP4_VARIANT } from "@openagentsinc/agent/sidecars/catalog.ts"
import {
  createBypassPermissionsDialogDescriptor,
  createInvalidSettingsDialogDescriptor,
  createMCPServerMultiselectDialogDescriptor,
  createWorktreeExitDialogDescriptor,
  renderBypassPermissionsDialog,
  renderInvalidSettingsDialog,
  renderMCPServerMultiselectDialog,
  renderWorktreeExitDialog
} from "../../src/tui/modals/safetyGuards.ts"
import { createSkillsModalDescriptor, renderSkillsModal } from "../../src/tui/modals/skillsModal.ts"
import { createTeamModalDescriptor, renderTeamModal } from "../../src/tui/modals/teamModal.ts"
import {
  createPermissionsModalDescriptor,
  renderPermissionsModal
} from "../../src/tui/permissionsModal.ts"
import { PromptQueue, renderPromptQueueBar } from "../../src/tui/promptQueue.ts"
import {
  createQuestionModalDescriptor,
  renderQuestionModal
} from "../../src/tui/questionModal.ts"
import {
  createResumePickerModalDescriptor,
  createResumePickerState,
  renderResumePicker
} from "../../src/tui/resumePicker.ts"
import {
  createRewindModalDescriptor,
  renderRewindModal
} from "../../src/tui/rewindModal.ts"
import { renderStatusLineSlot } from "../../src/tui/statusLine.ts"
import { renderSubagentPanel } from "../../src/tui/subagentView.ts"
import { createTasksModalDescriptor, renderTasksModal } from "../../src/tui/tasksModal.ts"
import {
  createPsionicSyntaxStyle,
  createPsionicThinkingSyntaxStyle,
  DARK_ANSI_PSIONIC_THEME,
  DARK_DALTONIZED_PSIONIC_THEME,
  PSIONIC_DARK_THEME,
  LIGHT_ANSI_PSIONIC_THEME,
  LIGHT_DALTONIZED_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  type PsionicThemeTokens
} from "../../src/tui/theme.ts"
import {
  createPsionicRedactedThinkingBlock,
  createPsionicThinkingBlock
} from "../../src/tui/thinkingBlock.ts"
import { createToastRenderable } from "../../src/tui/toastQueue.ts"
import {
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable,
  renderToolCall,
  type ToolRenderContext
} from "../../src/tui/toolRenderers.ts"
import { createTrustDialogDescriptor, renderTrustDialog } from "../../src/tui/trustDialog.ts"
import { renderWelcomeCard } from "../../src/tui/welcomeCard.ts"

export type StoryCategory =
  | "Core Shell & HUD"
  | "Transcript, Diffs & Tools"
  | "Blocking Approvals & Flows"
  | "Core Pickers & Diagnostics"
  | "Management Modals"
  | "Safety Guards"

export type ReviewThemeId =
  | "dark"
  | "light"
  | "dark-daltonized"
  | "light-daltonized"
  | "dark-ansi"
  | "light-ansi"

export const REVIEW_THEMES: Readonly<
  Record<ReviewThemeId, { readonly label: string; readonly tokens: PsionicThemeTokens }>
> = {
  dark: { label: "Psionic Dark (Default)", tokens: PSIONIC_DARK_THEME },
  light: { label: "Light", tokens: LIGHT_PSIONIC_THEME },
  "dark-daltonized": { label: "Dark Daltonized", tokens: DARK_DALTONIZED_PSIONIC_THEME },
  "light-daltonized": { label: "Light Daltonized", tokens: LIGHT_DALTONIZED_PSIONIC_THEME },
  "dark-ansi": { label: "Dark ANSI-16", tokens: DARK_ANSI_PSIONIC_THEME },
  "light-ansi": { label: "Light ANSI-16", tokens: LIGHT_ANSI_PSIONIC_THEME }
}

export const ALL_REVIEW_THEME_IDS: ReadonlyArray<ReviewThemeId> = [
  "dark",
  "light",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
]

export interface StoryMountOptions {
  readonly width: number
  readonly height: number
  readonly verbose?: boolean | undefined
}

export interface MountedStoryHandle {
  readonly handleKey?: ((key: ModalKeyInput) => boolean) | undefined
  readonly cleanup?: (() => void) | undefined
}

export interface VisualReviewStory {
  readonly id: string
  readonly title: string
  readonly category: StoryCategory
  readonly wave: string
  readonly description: string
  readonly checklist: ReadonlyArray<string>
  readonly mount: (
    renderer: CliRenderer,
    container: BoxRenderable,
    theme: PsionicThemeTokens,
    options: StoryMountOptions
  ) => MountedStoryHandle | void
}

// ---------------------------------------------------------------------------
// Deterministic Local-Psionic Fixtures
// ---------------------------------------------------------------------------

const FIXTURE_NOW_MS = Date.parse("2026-12-16T18:30:00.000Z")
const FIXTURE_CWD = "/Users/admin/work/openagents"
const FIXTURE_HOME = "/Users/admin"

const FIXTURE_MODELS: ReadonlyArray<AvailableModelOption> = [
  {
    id: "psionic/qwen4-27b-pq4a",
    label: "Qwen4 27B PQ4A (Local Metal)",
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    contextLimit: 131_072,
    status: "live",
    aliases: ["qwen4", "pq4a"]
  },
  {
    id: "psionic/inkling-9b-metal",
    label: "Inkling 9B (Local Metal)",
    provider: "psionic-inkling",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:18794/v1",
    contextLimit: 65_536,
    status: "live",
    aliases: ["inkling"]
  },
  {
    id: "psionic/ergo-35b-a3b",
    label: "Ergo 35B-A3B (Installed Pack)",
    provider: "psionic-ergo",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8091/v1",
    contextLimit: 131_072,
    status: "local-installed",
    aliases: ["ergo"]
  }
]

const FIXTURE_OLD_SOURCE = [
  "export function resolveLocalEndpoint(rawUrl?: string): URL {",
  "  const candidate = rawUrl ?? 'http://127.0.0.1:8093/v1'",
  "  const parsed = new URL(candidate)",
  "  return parsed",
  "}",
  "",
  "export function formatContextPct(used: number, max: number): string {",
  "  const pct = Math.round((used / max) * 100)",
  "  return `${pct}%`",
  "}"
].join("\n")

const FIXTURE_NEW_SOURCE = [
  "export function resolveLocalEndpoint(rawUrl?: string): URL {",
  "  const candidate = (rawUrl ?? 'http://127.0.0.1:8093/v1').trim()",
  "  const parsed = new URL(candidate)",
  "  assertStrictLoopbackHost(parsed.hostname)",
  "  return parsed",
  "}",
  "",
  "export function formatContextPct(used: number, max: number): string {",
  "  if (max <= 0) return '0%'",
  "  const pct = Math.min(100, Math.round((used / max) * 100))",
  "  return `${pct}% ctx`",
  "}"
].join("\n")

const FIXTURE_DIFF_LINES = buildInlineDiffFromToolArgs(
  "edit",
  JSON.stringify({
    path: "src/runtime/localInferenceGuard.ts",
    oldString: FIXTURE_OLD_SOURCE,
    newString: FIXTURE_NEW_SOURCE
  })
)

const FIXTURE_SESSIONS: ReadonlyArray<SavedSessionSummary> = [
  {
    sessionId: "sess_91a4b2" as SessionId,
    filePath: "/Users/admin/.openagents/psionic-code/sessions/sess_91a4b2.jsonl",
    cwd: FIXTURE_CWD,
    provider: "psionic-pq4a",
    model: "psionic/qwen4-27b-pq4a",
    startedAt: new Date(FIXTURE_NOW_MS - 62 * 60_000).toISOString(),
    updatedAt: new Date(FIXTURE_NOW_MS - 18 * 60_000).toISOString(),
    turns: 14,
    firstPrompt: "Implement Myers word-level inline diffs & transcript replay",
    totalTokens: 64_200
  },
  {
    sessionId: "sess_77c10e" as SessionId,
    filePath: "/Users/admin/.openagents/psionic-code/sessions/sess_77c10e.jsonl",
    cwd: FIXTURE_CWD,
    provider: "psionic-pq4a",
    model: "psionic/qwen4-27b-pq4a",
    startedAt: new Date(FIXTURE_NOW_MS - 5 * 3_600_000).toISOString(),
    updatedAt: new Date(FIXTURE_NOW_MS - 4 * 3_600_000).toISOString(),
    turns: 9,
    firstPrompt: "Audit v0.2 purity gate & eliminate cloud fallbacks",
    totalTokens: 38_900
  },
  {
    sessionId: "sess_43e88f" as SessionId,
    filePath: "/Users/admin/.openagents/psionic-code/sessions/sess_43e88f.jsonl",
    cwd: "/Users/admin/work/psionic",
    provider: "psionic-inkling",
    model: "psionic/inkling-9b-metal",
    startedAt: new Date(FIXTURE_NOW_MS - 27 * 3_600_000).toISOString(),
    updatedAt: new Date(FIXTURE_NOW_MS - 26 * 3_600_000).toISOString(),
    turns: 6,
    firstPrompt: "Wire stdio JSON-RPC 2.0 LSP hover & call hierarchy",
    totalTokens: 21_400
  }
]

const FIXTURE_CHAT_HISTORY: ReadonlyArray<ChatMessage> = [
  {
    role: "user",
    content: "Add loopback enforcement to resolveLocalEndpoint and update formatContextPct."
  },
  {
    role: "assistant",
    content:
      "I updated `src/runtime/localInferenceGuard.ts` with `assertStrictLoopbackHost` and guarded `max <= 0` in `formatContextPct`.\n\n```ts\nexport function resolveLocalEndpoint(rawUrl?: string): URL {\n  const parsed = new URL((rawUrl ?? 'http://127.0.0.1:8093/v1').trim())\n  assertStrictLoopbackHost(parsed.hostname)\n  return parsed\n}\n```"
  },
  {
    role: "user",
    content: "Run the local unit suite to confirm everything passes."
  },
  {
    role: "assistant",
    content:
      "All 72 suites (522 tests) in `vitest.local.config.ts` passed with 0 failures.\n\n```sh\npnpm --dir apps/psionic-code test:local\n```"
  }
]

const FIXTURE_COMMANDS: ReadonlyArray<CommandDescriptor> = [
  { name: "config", description: "Open 3-tab settings, status, and local usage modal", kind: "local", aliases: ["settings"] },
  { name: "model", description: "Switch local Psionic model and adjust reasoning effort", kind: "local" },
  { name: "permissions", description: "Manage allow/ask/deny rules and workspace directories", kind: "local", aliases: ["perms"] },
  { name: "context", description: "Inspect 10x10 token budget breakdown across context window", kind: "local" },
  { name: "doctor", description: "Run local Psionic health, ripgrep, git, and MCP diagnostics", kind: "local" },
  { name: "rewind", description: "Rewind code and/or conversation to a prior checkpoint", kind: "local" },
  { name: "mcp", description: "Inspect and manage stdio/HTTP/OAuth MCP servers & resources", kind: "local" },
  { name: "diff", description: "Inspect workspace and per-turn Myers inline diffs", kind: "local" },
  { name: "tasks", description: "Tail output or kill running background tasks & subagents", kind: "local" }
]

const FIXTURE_MCP_SERVERS: ReadonlyArray<McpServerState> = [
  {
    spec: {
      key: "workspace:github-local",
      name: "github-local",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      valuesToEnter: [],
      dropped: [],
      disabled: false,
      sources: [{ agent: "workspace", filePath: `${FIXTURE_CWD}/.mcp.json`, displayPath: ".mcp.json" }]
    },
    status: "connected",
    tools: [
      { name: "list_pull_requests", description: "List pull requests for a repository" },
      { name: "get_issue", description: "Read issue metadata and timeline" },
      { name: "search_code", description: "Search code across repositories" }
    ],
    resources: [
      {
        serverName: "github-local",
        uri: "github://openagents/pulls/open",
        name: "Open Pull Requests",
        mimeType: "application/json"
      }
    ],
    prompts: [
      {
        serverName: "github-local",
        name: "review-pr",
        description: "Structured code review prompt for a PR"
      }
    ]
  },
  {
    spec: {
      key: "psionic:docs-http",
      name: "docs-http",
      transport: "http",
      url: "https://mcp.example.internal/sse",
      valuesToEnter: [],
      dropped: [],
      disabled: false,
      sources: [
        {
          agent: "claude",
          filePath: "/Users/admin/.openagents/psionic-code/mcp.json",
          displayPath: "~/.openagents/psionic-code/mcp.json"
        }
      ]
    },
    status: "disconnected",
    tools: [{ name: "search_docs", description: "Query internal engineering docs" }],
    resources: [],
    prompts: []
  },
  {
    spec: {
      key: "workspace:sqlite-dev",
      name: "sqlite-dev",
      transport: "stdio",
      command: "mcp-server-sqlite",
      args: ["--db", "./tmp/dev.sqlite"],
      valuesToEnter: [],
      dropped: [],
      disabled: false,
      sources: [{ agent: "workspace", filePath: `${FIXTURE_CWD}/.mcp.json`, displayPath: ".mcp.json" }]
    },
    status: "error",
    error: "ENOENT: spawn mcp-server-sqlite failed",
    tools: [],
    resources: [],
    prompts: []
  }
]

function createMockMcpManager(): McpManagerLike {
  return {
    listServers: () => FIXTURE_MCP_SERVERS,
    refreshDiscovery: () => FIXTURE_MCP_SERVERS,
    connectServer: async (name) => ({ ok: true, message: `Connected to ${name}` }),
    disconnectServer: () => true,
    listResources: async () => [
      {
        serverName: "github-local",
        uri: "github://openagents/pulls/open",
        name: "Open Pull Requests",
        mimeType: "application/json"
      },
      {
        serverName: "github-local",
        uri: "file://docs/09-v02-roadmap.md",
        name: "v0.2 Execution Roadmap",
        mimeType: "text/markdown"
      }
    ],
    readResource: async (serverName, uri) => {
      const text = JSON.stringify({ openPrs: 4, status: "healthy" }, null, 2)
      return {
        serverName,
        uri,
        contents: [
          {
            kind: "text",
            uri,
            mimeType: "application/json",
            text,
            byteLength: text.length
          }
        ]
      }
    },
    listPrompts: async () => [
      {
        serverName: "github-local",
        name: "review-pr",
        description: "Structured code review prompt"
      }
    ],
    getPrompt: async (serverName, promptName) => ({
      serverName,
      promptName,
      description: `Prompt ${promptName}`,
      messages: [{ role: "user", content: "Review diff carefully." }]
    }),
    authenticateServerOAuth: async () => ({
      serverKey: "psionic:docs-http",
      resourceUrl: "https://mcp.example.internal/sse",
      accessToken: "mock-token",
      tokenType: "Bearer",
      updatedAtMs: FIXTURE_NOW_MS,
      scopes: ["read"],
      redirectUri: "http://127.0.0.1:4302/callback",
      clientId: "psionic-code-local",
      issuer: "https://mcp.example.internal",
      resourceUri: "https://mcp.example.internal/sse",
      authorizationEndpoint: "https://mcp.example.internal/oauth/authorize",
      tokenEndpoint: "https://mcp.example.internal/oauth/token",
      serverName: "docs-http"
    })
  }
}

const FIXTURE_DOCTOR_REPORT: DoctorReport = {
  ok: true,
  version: "0.2.0-preview",
  cwd: FIXTURE_CWD,
  generatedAt: new Date(FIXTURE_NOW_MS).toISOString(),
  durationMs: 142,
  counts: { pass: 5, warn: 2, fail: 1, total: 8 },
  checks: [
    {
      id: "psionic-qwen4",
      title: "Local Psionic Qwen4 Server",
      category: "runtime",
      status: "pass",
      summary: "Healthy at http://127.0.0.1:8093/v1 (max_ctx=131072, Metal GPU active)",
      durationMs: 18
    },
    {
      id: "psionic-decision",
      title: "Decision-8B Sidecar",
      category: "runtime",
      status: "pass",
      summary: "Healthy at http://127.0.0.1:8094/v1 (loopback verified)",
      durationMs: 14
    },
    {
      id: "ripgrep",
      title: "ripgrep (rg) Binary",
      category: "tools",
      status: "pass",
      summary: "rg 14.1.1 detected on PATH (glob & grep fast path enabled)",
      durationMs: 9
    },
    {
      id: "git-repo",
      title: "Git Repository State",
      category: "workspace",
      status: "pass",
      summary: "Branch main clean · git 2.47.1",
      durationMs: 12
    },
    {
      id: "bash-sandbox",
      title: "Bash Execution Mode",
      category: "config",
      status: "pass",
      summary: "Unsandboxed full-access local bash (v0.2 default)",
      durationMs: 2
    },
    {
      id: "instruction-size",
      title: "Instruction Files (AGENTS.md)",
      category: "workspace",
      status: "warn",
      summary: "AGENTS.md is 18.4 KB (recommended < 16 KB to keep prompt cache lean)",
      detail: "Large project instruction files consume context tokens on every session start.",
      fix: "Split archival notes into linked docs/ files.",
      durationMs: 5
    },
    {
      id: "mcp-oauth",
      title: "MCP Server: docs-http",
      category: "extensibility",
      status: "warn",
      summary: "Server requires OAuth authentication before tools can be called",
      fix: "Run /mcp and press 'a' on docs-http to complete OAuth.",
      durationMs: 22
    },
    {
      id: "mcp-sqlite",
      title: "MCP Server: sqlite-dev",
      category: "extensibility",
      status: "fail",
      summary: "Command 'mcp-server-sqlite' not found on PATH",
      detail: "Configured in .mcp.json (project scope). Spawn returned ENOENT.",
      fix: "Install mcp-server-sqlite or disable sqlite-dev in /mcp.",
      durationMs: 11
    }
  ]
}

const FIXTURE_PERMISSION_RULES: ReadonlyArray<PermissionRule> = [
  { toolName: "bash", pattern: "pnpm test*", behavior: "allow", source: "projectSettings" },
  { toolName: "bash", pattern: "git status*", behavior: "allow", source: "userSettings" },
  { toolName: "read", pattern: "**/*", behavior: "allow", source: "userSettings" },
  { toolName: "bash", pattern: "git push*", behavior: "ask", source: "projectSettings" },
  { toolName: "bash", pattern: "rm -rf /*", behavior: "deny", source: "policy" }
]

const FIXTURE_HOOKS: ReadonlyArray<HookDefinition> = [
  {
    event: "PostToolUse",
    matcher: "edit|write",
    type: "command",
    command: "pnpm --dir apps/psionic-code check",
    async: true,
    timeoutMs: 30_000
  },
  {
    event: "PreToolUse",
    matcher: "bash",
    type: "prompt",
    prompt: "Verify command does not target production TEE hosts."
  },
  {
    event: "Stop",
    type: "http",
    url: "http://127.0.0.1:4999/hooks/session-stop",
    async: true
  }
]

function addSectionHeader(
  renderer: CliRenderer,
  parent: BoxRenderable,
  theme: PsionicThemeTokens,
  title: string,
  id: string
): void {
  parent.add(
    new TextRenderable(renderer, {
      id,
      content: `── ${title} ──`,
      fg: theme.feedback.info
    })
  )
}

function clearBox(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

function mountDescriptorStory<TState, TResult>(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  bundle: {
    readonly descriptor: {
      readonly handleKey: (
        key: ModalKeyInput
      ) => { readonly handled: boolean; readonly redraw?: boolean | undefined }
      readonly getState: () => TState
    }
  },
  renderFn: (
    r: CliRenderer,
    box: BoxRenderable,
    t: PsionicThemeTokens,
    state: TState
  ) => void
): MountedStoryHandle {
  const draw = (): void => {
    clearBox(container)
    renderFn(renderer, container, theme, bundle.descriptor.getState())
  }
  draw()
  return {
    handleKey: (key) => {
      const res = bundle.descriptor.handleKey(key)
      if (res.handled) {
        draw()
        return true
      }
      return false
    }
  }
}

// ---------------------------------------------------------------------------
// All Visual Review Stories (43 States Across 6 Categories)
// ---------------------------------------------------------------------------

export const VISUAL_REVIEW_STORIES: ReadonlyArray<VisualReviewStory> = [
  // =========================================================================
  // Category 1: Core Shell & HUD
  // =========================================================================
  {
    id: "welcome-card",
    title: "Welcome Card (3-Line Left Ψ Emblem & Responsive Narrow)",
    category: "Core Shell & HUD",
    wave: "Wave 3D",
    description:
      "Compact 3-line startup WelcomeCard matching the 3-row Ψ emblem: title + version, model + inline backend (no effort suffix), and workspace + git branch.",
    checklist: [
      "Strictly 3 rows matching the 3-row Ψ emblem in the left column",
      "Backend sits inline on row 2 (PQ4A · Local CUDA / Local Metal) with zero effort:auto clutter",
      "Warning notice readable in all themes"
    ],
    mount: (renderer, container, theme, { width }) => {
      renderWelcomeCard(
        renderer,
        container,
        theme,
        {
          version: "0.2.0",
          modelName: "PQ4A",
          endpointUrl: "Local CUDA",
          cwd: FIXTURE_CWD,
          homeDir: FIXTURE_HOME,
          gitBranch: "main",
          recentSessions: FIXTURE_SESSIONS,
          tips: [
            "Press ? for instant shortcuts · Esc+Esc to rewind · !cmd for direct bash",
            "Use Ctrl+O to expand collapsed tool output and inline diffs"
          ],
          statusNotices: [
            {
              code: "custom",
              severity: "info",
              message: "Local Psionic Qwen4-27B PQ4A ready (131k ctx · Metal)"
            },
            {
              code: "mcp_failures",
              severity: "warning",
              message: "1 MCP server (docs-http) needs OAuth",
              hint: "Run /mcp to authenticate"
            }
          ],
          nowMs: FIXTURE_NOW_MS
        },
        width
      )
    }
  },
  {
    id: "hud-pills-and-statusline",
    title: "Mode Pills, Context Meter, !bash Chrome & StatusLine",
    category: "Core Shell & HUD",
    wave: "Wave 1F / 3B",
    description:
      "All permission mode pills (faint-yellow bypassing permissions, asking permissions, accepting edits), 3 context-window meter severities, custom shell statusLine, !bash escape border, and queued prompt bar.",
    checklist: [
      "bypassPermissions pill renders as calm faint-yellow 'bypassing permissions' with zero arrows",
      "ask mode renders as 'asking permissions' instead of 'perm:ask'",
      "Context meter transitions clearly across normal / warning / critical",
      "!bash composer chrome clearly distinguishes shell mode from prompt mode"
    ],
    mount: (renderer, container, theme, { width }) => {
      container.padding = 1
      container.gap = 1

      addSectionHeader(renderer, container, theme, "Permission Mode Pills", "hdr-pills")
      const pillRow = new BoxRenderable(renderer, {
        id: "pill-row",
        flexDirection: "row",
        gap: 2,
        flexWrap: "wrap"
      })
      for (const mode of ["ask", "acceptEdits", "bypassPermissions"] as const) {
        pillRow.add(
          new TextRenderable(renderer, {
            id: `pill-${mode}`,
            content: buildPermissionModePillStyledText(mode, theme)
          })
        )
      }
      container.add(pillRow)

      addSectionHeader(renderer, container, theme, "Context Window Meter (Normal / Warning / Critical)", "hdr-ctx")
      for (const [label, used] of [
        ["normal", 42_000],
        ["warning", 92_000],
        ["critical", 125_500]
      ] as const) {
        const meter = formatContextWindowMeter({ usedTokens: used, contextWindow: 131_072 })
        container.add(
          new TextRenderable(renderer, {
            id: `ctx-${label}`,
            content: buildContextWindowMeterStyledText(meter, theme)
          })
        )
      }

      addSectionHeader(renderer, container, theme, "Footer Left (Bypassing vs Asking Permissions)", "hdr-footer")
      for (const footerPerm of ["bypassPermissions", "ask"] as const) {
        container.add(
          new TextRenderable(renderer, {
            id: `footer-left-${footerPerm}`,
            content: buildFooterLeftStyledText(
              {
                mode: "local",
                endpoint: {
                  provider: "psionic-pq4a",
                  protocol: "openai",
                  baseUrl: "http://127.0.0.1:8093/v1",
                  model: "local/pq4a",
                  contextLimit: 131_072
                },
                permissionMode: footerPerm,
                gitBranch: "main",
                backgroundBashCount: 2,
                mcpConnectedCount: 2,
                contextMeter: formatContextWindowMeter({ usedTokens: 14_400, contextWindow: 131_072 })
              },
              theme
            )
          })
        )
      }

      addSectionHeader(renderer, container, theme, "Custom Shell StatusLine Slot", "hdr-sl")
      const slBox = new BoxRenderable(renderer, { id: "sl-slot", flexDirection: "column" })
      renderStatusLineSlot(renderer, slBox, theme, {
        status: "ok",
        line: "⚡ Metal 82 tok/s · main* · 0 errors · local-only",
        plainText: "⚡ Metal 82 tok/s · main* · 0 errors · local-only",
        visibleWidth: 48,
        updatedAtMs: FIXTURE_NOW_MS,
        durationMs: 12,
        exitCode: 0
      })
      container.add(slBox)

      addSectionHeader(renderer, container, theme, "!bash Escape Mode Composer Chrome & Prompt Queue", "hdr-bash")
      const bashStyle = getComposerChromeStyle("bash", theme)
      const bashComposer = new BoxRenderable(renderer, {
        id: "bash-composer",
        border: true,
        borderColor: bashStyle.borderColor,
        paddingLeft: 1,
        paddingRight: 1
      })
      bashComposer.add(
        new TextRenderable(renderer, {
          id: "bash-input",
          content: `${bashStyle.promptGlyph} git status --short && pnpm --dir apps/psionic-code check`,
          fg: bashStyle.glyphColor
        })
      )
      container.add(bashComposer)

      const queue = new PromptQueue()
      queue.enqueue("After tests pass, run /diff to review the guard changes.")
      queue.enqueue("Update docs/09-v02-parallel-agent-execution-roadmap.md")
      const qBox = new BoxRenderable(renderer, { id: "queue-slot", flexDirection: "column" })
      renderPromptQueueBar(renderer, qBox, theme, queue, { maxWidth: Math.max(40, width - 4) })
      container.add(qBox)
    }
  },
  {
    id: "toasts-and-autocomplete",
    title: "4-Tier Toasts & Autocomplete Popups",
    category: "Core Shell & HUD",
    wave: "Wave 1E / 1G",
    description:
      "All 4 ToastQueueController severities (info, success, warning, error with queued count badge) alongside the fixed-width /command and @file autocomplete popup.",
    checklist: [
      "All 4 toast severities are visually distinct with crisp contrast",
      "Autocomplete popup aligns command/path labels, descriptions, and selected row",
      "No awkward text wrapping at 76-col narrow width"
    ],
    mount: (renderer, container, theme) => {
      container.padding = 1
      container.gap = 1

      addSectionHeader(renderer, container, theme, "Toast Queue (All 4 Tiers)", "hdr-toasts")
      const toasts = [
        {
          id: "t1",
          tier: "info" as const,
          priority: "low" as const,
          message: "Compacted 18 earlier turns · restored top 5 read files",
          count: 1,
          durationMs: 4000,
          remainingMs: 3200,
          persistent: false,
          createdAt: FIXTURE_NOW_MS,
          updatedAt: FIXTURE_NOW_MS
        },
        {
          id: "t2",
          tier: "success" as const,
          priority: "medium" as const,
          message: "Copied code block (14 lines) via OSC 52 + pbcopy",
          count: 1,
          durationMs: 4000,
          remainingMs: 3500,
          persistent: false,
          createdAt: FIXTURE_NOW_MS,
          updatedAt: FIXTURE_NOW_MS
        },
        {
          id: "t3",
          tier: "warning" as const,
          priority: "high" as const,
          message: "Local Psionic endpoint busy — switching to fallback :8091",
          count: 2,
          durationMs: 6000,
          remainingMs: 4800,
          persistent: false,
          createdAt: FIXTURE_NOW_MS,
          updatedAt: FIXTURE_NOW_MS
        },
        {
          id: "t4",
          tier: "error" as const,
          priority: "immediate" as const,
          message: "MCP server sqlite-dev exited with ENOENT (run /mcp)",
          count: 1,
          durationMs: 8000,
          remainingMs: 7400,
          persistent: true,
          actionHint: "Run /mcp",
          createdAt: FIXTURE_NOW_MS,
          updatedAt: FIXTURE_NOW_MS
        }
      ]
      for (let i = 0; i < toasts.length; i++) {
        container.add(createToastRenderable(renderer, theme, toasts[i]!, i === 3 ? 2 : 0))
      }

      addSectionHeader(renderer, container, theme, "/command & @file Autocomplete Popup", "hdr-ac")
      const items: ReadonlyArray<AutocompleteItem> = [
        {
          kind: "slash",
          label: "/context",
          detail: "Inspect 10x10 token budget breakdown",
          replacement: "/context ",
          replaceStart: 0,
          replaceEnd: 2,
          submitImmediately: false
        },
        {
          kind: "slash",
          label: "/config",
          detail: "Open 3-tab Status | Config | Usage modal",
          replacement: "/config ",
          replaceStart: 0,
          replaceEnd: 2,
          submitImmediately: false
        },
        {
          kind: "slash",
          label: "/copy",
          detail: "Copy assistant response or fenced code block",
          replacement: "/copy ",
          replaceStart: 0,
          replaceEnd: 2,
          submitImmediately: false
        },
        {
          kind: "file",
          label: "@src/tui/chatApp.ts",
          detail: "TypeScript · 7.6K lines",
          replacement: "@src/tui/chatApp.ts ",
          replaceStart: 0,
          replaceEnd: 5,
          submitImmediately: false
        },
        {
          kind: "agent",
          label: "@code-reviewer",
          detail: "Subagent · read-only audit",
          replacement: "@code-reviewer ",
          replaceStart: 0,
          replaceEnd: 5,
          submitImmediately: false
        }
      ]
      const popupBox = new BoxRenderable(renderer, { id: "ac-popup", flexDirection: "column" })
      renderAutocompletePopup(renderer, popupBox, theme, items, 1)
      container.add(popupBox)
    }
  },
  {
    id: "thinking-and-subagents",
    title: "Thinking Blocks (Live + Redacted) & Subagent Panel",
    category: "Core Shell & HUD",
    wave: "Wave 1F / 1G",
    description:
      "Live elapsed thinking block with reasoning token count, redacted-thinking placeholder, and active Subagent status panel.",
    checklist: [
      "Thinking block header clearly displays elapsed time and reasoning tokens",
      "Redacted thinking block is visually muted and unambiguous",
      "Subagent panel displays active/completed agents and model badges"
    ],
    mount: (renderer, container, theme, { width }) => {
      container.padding = 1
      container.gap = 1
      const thinkingSyntax = createPsionicThinkingSyntaxStyle(renderer.nativeScene, theme)

      addSectionHeader(renderer, container, theme, "Live Reasoning Thinking Block", "hdr-think")
      const liveBlock = createPsionicThinkingBlock(renderer, thinkingSyntax, theme, {
        idPrefix: "think-live",
        initialOpen: true,
        streaming: true,
        elapsedMs: 4_800,
        reasoningTokens: 642,
        content:
          "Checking loopback validation in `resolveLocalEndpoint`.\n1. Parse URL safely and reject non-loopback hostnames.\n2. Ensure `PSIONIC_BASE_URL` preserves `:8093` default."
      })
      container.add(liveBlock.box)

      addSectionHeader(renderer, container, theme, "Redacted Thinking Placeholder", "hdr-redact")
      const redacted = createPsionicRedactedThinkingBlock(renderer, thinkingSyntax, theme, {
        idPrefix: "think-redacted",
        elapsedMs: 1_900
      })
      container.add(redacted.box)

      addSectionHeader(renderer, container, theme, "Active Subagents Panel", "hdr-sub")
      const subBox = new BoxRenderable(renderer, { id: "sub-panel", flexDirection: "column" })
      const records: ReadonlyArray<SubagentRecord> = [
        {
          id: "sub_1" as AgentId,
          subagentType: "explore",
          description: "Inspect Myers diff edge cases in src/tui/diff.ts",
          purposeSummary: "Audit Myers diff edge cases",
          activitySummary: "Reading src/tui/diff.ts (4 tool calls)",
          prompt: "Inspect Myers diff edge cases",
          model: "psionic/qwen4-27b-pq4a",
          startTime: FIXTURE_NOW_MS - 12_400,
          status: "running",
          progressSummary: "4 tool calls · 12s",
          toolCount: 4,
          tokenCount: 6_400,
          dismissed: false,
          entries: [],
          abortController: new AbortController(),
          session: undefined as unknown as SubagentRecord["session"]
        },
        {
          id: "sub_2" as AgentId,
          subagentType: "explore",
          description: "Verify 0 forbidden imports in dist/npm bundle",
          purposeSummary: "Check v0.2 purity receipt",
          activitySummary: "Completed · 0 forbidden modules",
          prompt: "Audit purity receipt",
          model: "psionic/inkling-9b-metal",
          startTime: FIXTURE_NOW_MS - 41_000,
          endTime: FIXTURE_NOW_MS - 26_000,
          status: "completed",
          progressSummary: "3 tool calls · 15s",
          toolCount: 3,
          tokenCount: 4_820,
          dismissed: false,
          entries: [],
          abortController: new AbortController(),
          session: undefined as unknown as SubagentRecord["session"]
        }
      ]
      renderSubagentPanel(renderer, subBox, theme, {
        records,
        selectedIndex: 0,
        viewingSubagentId: undefined,
        maxWidth: Math.max(44, width - 4),
        nowMs: FIXTURE_NOW_MS,
        onSelectMain: () => {},
        onSelectSubagent: () => {}
      })
      container.add(subBox)
      return {
        cleanup: () => {
          liveBlock.dispose()
          redacted.dispose()
        }
      }
    }
  },

  // =========================================================================
  // Category 2: Transcript, Diffs & Tools
  // =========================================================================
  {
    id: "myers-inline-diff",
    title: "Myers Unified Diff + Word-Level Highlights",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1C",
    description:
      "Real Myers unified hunk diff with right-aligned line-number gutters, paired-line word-level intra-line highlights, syntax tinting, and Added/Removed summary.",
    checklist: [
      "Line-number gutters stay aligned across deletions, additions, and context",
      "Intra-line word edits (`.trim()`, `ctx`) are highlighted distinctly",
      "Legible in light, dark, daltonized, and ANSI-16 palettes"
    ],
    mount: (renderer, container, theme) => {
      container.padding = 1
      container.gap = 1
      addSectionHeader(renderer, container, theme, "src/runtime/localInferenceGuard.ts", "hdr-diff")
      container.add(
        createDiffBlockRenderable(renderer, theme, FIXTURE_DIFF_LINES, {
          filePath: "src/runtime/localInferenceGuard.ts",
          showLineNumbers: true
        })
      )
    }
  },
  {
    id: "tool-bash-streaming",
    title: "Bash Streaming 5-Line Tail & Stderr Truncation",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1G",
    description:
      "Active streaming Bash tool with blinking ⏺ indicator and 5-line rolling live tail, plus completed Bash call showing 3-line stdout/red stderr truncation and Ctrl+O expand hint.",
    checklist: [
      "Active Bash shows 5-line rolling live tail with stderr tinted cleanly",
      "Completed Bash truncates cleanly with '… +N lines (ctrl+o to expand)'",
      "Non-zero exit code displays clear failure badge"
    ],
    mount: (renderer, container, theme, { width, verbose }) => {
      container.padding = 1
      container.gap = 1
      const ctx: ToolRenderContext = {
        theme,
        verbose: Boolean(verbose),
        blinkOn: true,
        maxWidth: Math.max(44, width - 4),
        cwd: FIXTURE_CWD
      }

      const livePlan = renderToolCall(
        {
          id: "bash-live",
          name: "bash",
          summary: "pnpm --dir apps/psionic-code test:local",
          args: { command: "pnpm --dir apps/psionic-code test:local" },
          state: "running",
          elapsedMs: 6_400,
          liveTail: [
            { stream: "stdout", text: " ✓ tests/w0-local-purity.test.ts (14 tests) 210ms" },
            { stream: "stdout", text: " ✓ tests/w1c-myers-diff.test.ts (22 tests) 118ms" },
            { stream: "stdout", text: " ✓ tests/w1g-tool-renderers.test.ts (31 tests) 164ms" },
            { stream: "stderr", text: " WARN: local Metal prewarm taking 1.2s on cold cache" },
            { stream: "stdout", text: " ❯ tests/w2c-chatapp-wiring.test.ts (running...)" }
          ]
        },
        ctx
      )
      const liveNode = createToolCallRenderable(renderer, livePlan, theme)
      if (liveNode) container.add(liveNode)

      const errPlan = renderToolCall(
        {
          id: "bash-err",
          name: "bash",
          summary: "bun scripts/verify-local-bundle.ts",
          args: { command: "bun scripts/verify-local-bundle.ts" },
          state: "error",
          outcome: "error",
          exitCode: 1,
          elapsedMs: 1_820,
          stdout: [
            "Scanning 588 bundled inputs...",
            "Layer 1 (module graph): 0 forbidden modules",
            "Layer 2 (bundle strings): 1 match found",
            "Layer 3 (host binary): pending",
            "Layer 4 (smoke tests): skipped"
          ].join("\n"),
          stderr: [
            "Error: Forbidden string 'openagents.com/api/v1' found in src/chat/fallback.ts:44",
            "  at verifyBundleStrings (scripts/verify-local-bundle.ts:182:11)",
            "  at main (scripts/verify-local-bundle.ts:310:5)",
            "Purity gate failed (exit 1)"
          ].join("\n")
        },
        ctx
      )
      const errNode = createToolCallRenderable(renderer, errPlan, theme)
      if (errNode) container.add(errNode)
    }
  },
  {
    id: "tool-edit-write-verbose",
    title: "Edit Diff & Write Preview (Verbose / Ctrl+O)",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1G",
    description:
      "Verbose (Ctrl+O) rendering of Edit with inline Myers diff and Write with syntax-tinted file preview.",
    checklist: [
      "Edit tool renders inline Myers diff cleanly inside the transcript",
      "Write tool previews newly created lines with clear line count",
      "Tool headers align cleanly with outcome badges"
    ],
    mount: (renderer, container, theme, { width }) => {
      container.padding = 1
      container.gap = 1
      const ctx: ToolRenderContext = {
        theme,
        verbose: true,
        maxWidth: Math.max(44, width - 4),
        cwd: FIXTURE_CWD
      }

      const editPlan = renderToolCall(
        {
          id: "edit-1",
          name: "edit",
          summary: "src/runtime/localInferenceGuard.ts",
          args: {
            path: "src/runtime/localInferenceGuard.ts",
            oldString: FIXTURE_OLD_SOURCE,
            newString: FIXTURE_NEW_SOURCE
          },
          state: "success",
          outcome: "ok",
          elapsedMs: 42
        },
        ctx
      )
      const editNode = createToolCallRenderable(renderer, editPlan, theme)
      if (editNode) container.add(editNode)

      const writePlan = renderToolCall(
        {
          id: "write-1",
          name: "write",
          summary: "scripts/sandbox-session.sh",
          args: {
            path: "scripts/sandbox-session.sh",
            content:
              "#!/usr/bin/env bash\nset -euo pipefail\nexport PSIONIC_CONFIG_DIR=\"/tmp/psionic-sandbox-cfg\"\necho \"Launching isolated Psionic Code sandbox...\"\n"
          },
          state: "success",
          outcome: "ok",
          elapsedMs: 19
        },
        ctx
      )
      const writeNode = createToolCallRenderable(renderer, writePlan, theme)
      if (writeNode) container.add(writeNode)
    }
  },
  {
    id: "tool-burst-and-agent-tree",
    title: "Collapsed Read/Search Burst & Inline Agent Tree",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1G",
    description:
      "CollapsedReadSearchGroup batching consecutive Read/Grep/Glob calls alongside an inline Agent subagent tree with ├─ / └─ branches.",
    checklist: [
      "Read/Search burst folds cleanly into a compact summary line",
      "Inline Agent tree renders nested tool activity with tree connectors",
      "Toggling verbose (F4 in Storybook) expands the collapsed burst"
    ],
    mount: (renderer, container, theme, { width, verbose }) => {
      container.padding = 1
      container.gap = 1
      const ctx: ToolRenderContext = {
        theme,
        verbose: Boolean(verbose),
        blinkOn: true,
        maxWidth: Math.max(44, width - 4),
        cwd: FIXTURE_CWD
      }

      const group = new CollapsedReadSearchGroup({ id: "burst-1" })
      group.addCall({
        id: "r1",
        name: "read",
        summary: "src/tui/chatApp.ts",
        args: { path: "src/tui/chatApp.ts" },
        state: "success",
        outcome: "ok"
      })
      group.addCall({
        id: "g1",
        name: "grep",
        summary: "createModalStackController",
        args: { pattern: "createModalStackController", path: "src/tui" },
        state: "success",
        outcome: "ok",
        preview: "12 matches across 8 files"
      })
      group.addCall({
        id: "gl1",
        name: "glob",
        summary: "src/tui/modals/*.ts",
        args: { pattern: "src/tui/modals/*.ts" },
        state: "success",
        outcome: "ok",
        preview: "9 files"
      })

      container.add(createCollapsedReadSearchGroupRenderable(renderer, group, ctx))

      const agentPlan = renderToolCall(
        {
          id: "agent-1",
          name: "agent",
          summary: "Audit Wave 3 modal keyboard shortcuts",
          args: { description: "Audit Wave 3 modal keyboard shortcuts", subagent_type: "explorer" },
          state: "running",
          elapsedMs: 9_200,
          durationMs: 9_200,
          agentTree: {
            agentType: "explorer",
            label: "Audit Wave 3 modal keyboard shortcuts",
            model: "psionic/qwen4-27b-pq4a",
            toolUses: 3,
            tokens: 4_120,
            recentTools: [
              { name: "read", summary: "src/tui/modalPrimitives.ts", state: "success", durationMs: 40 },
              { name: "grep", summary: "handleKey src/tui/modals/", state: "success", durationMs: 85 },
              { name: "read", summary: "src/tui/modals/safetyGuards.ts", state: "running" }
            ]
          }
        },
        ctx
      )
      const agentNode = createToolCallRenderable(renderer, agentPlan, theme)
      if (agentNode) container.add(agentNode)
    }
  },
  {
    id: "tool-web-mcp-lsp",
    title: "WebFetch, WebSearch, MCP (10k Warn) & LSP Cards",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1G / 1I",
    description:
      "Per-tool renderers for WebFetch, WebSearch with domain filters, MCP resource read with large-payload warning, and stdio JSON-RPC LSP call hierarchy.",
    checklist: [
      "WebFetch & WebSearch render URLs, domains, and result counts clearly",
      "MCP card highlights large (>10k token) payload warning cleanly",
      "LSP card formats symbol + file:line cleanly"
    ],
    mount: (renderer, container, theme, { width, verbose }) => {
      container.padding = 1
      container.gap = 1
      const ctx: ToolRenderContext = {
        theme,
        verbose: Boolean(verbose),
        maxWidth: Math.max(44, width - 4),
        cwd: FIXTURE_CWD
      }

      const calls = [
        {
          id: "wf-1",
          name: "webfetch",
          summary: "https://opentui.dev/docs/testing",
          args: { url: "https://opentui.dev/docs/testing", prompt: "Extract createTestRenderer API" },
          state: "success" as const,
          outcome: "ok" as const,
          elapsedMs: 640,
          preview: "Extracted createTestRenderer, captureSpans, and mockInput methods (cached 15m)."
        },
        {
          id: "ws-1",
          name: "websearch",
          summary: "Myers diff algorithm linear space",
          args: { query: "Myers diff algorithm linear space", allowed_domains: ["en.wikipedia.org"] },
          state: "success" as const,
          outcome: "ok" as const,
          elapsedMs: 880,
          preview: "5 results (filtered to en.wikipedia.org)"
        },
        {
          id: "mcp-1",
          name: "mcp__github-local__list_pull_requests",
          summary: "openagents (state=open)",
          args: { repo: "openagents", state: "open" },
          state: "success" as const,
          outcome: "ok" as const,
          elapsedMs: 310,
          mcpInfo: {
            serverName: "github-local",
            toolName: "list_pull_requests",
            estimatedTokens: 12_400,
            parsedJson: {
              repository: "OpenAgentsInc/openagents",
              open_prs: 42,
              latest: "feat(psionic-code): Wave 3 interactive modals",
              url: "https://github.com/OpenAgentsInc/openagents/pulls"
            }
          },
          fullOutput: JSON.stringify({
            repository: "OpenAgentsInc/openagents",
            open_prs: 42,
            latest: "feat(psionic-code): Wave 3 interactive modals",
            url: "https://github.com/OpenAgentsInc/openagents/pulls"
          })
        },
        {
          id: "lsp-1",
          name: "lsp",
          summary: "incomingCalls createModalStackController",
          args: { operation: "incomingCalls", filePath: "src/tui/modalPrimitives.ts", line: 94, character: 17 },
          state: "success" as const,
          outcome: "ok" as const,
          elapsedMs: 95,
          lspInfo: {
            operation: "incomingCalls",
            symbol: "createModalStackController",
            filePath: "src/tui/modalPrimitives.ts",
            line: 94,
            character: 17,
            matchCount: 3,
            fileCount: 3,
            locations: [
              "src/tui/chatApp.ts:1435",
              "tests/w2c-chatapp-wiring.test.ts:88",
              "scripts/visual-review/stories.ts:412"
            ]
          }
        }
      ]
      for (const call of calls) {
        const node = createToolCallRenderable(renderer, renderToolCall(call, ctx), theme)
        if (node) container.add(node)
      }
    }
  },
  {
    id: "markdown-and-tables",
    title: "Markdown, OSC 8 Links & Narrow Table Fallback",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 1F",
    description:
      "Rich assistant Markdown with headings, inline code, fenced TypeScript block, clickable OSC 8 links, and table rendering (switches to vertical key-value cards under narrow widths).",
    checklist: [
      "Headings, bullets, and code fences have clean hierarchy and contrast",
      "Markdown table renders cleanly at 120 cols and stays readable at 76 cols",
      "Hyperlinks render with clean link styling"
    ],
    mount: (renderer, container, theme) => {
      container.padding = 1
      const syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
      const md = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
        id: "md-review",
        content: [
          "## Psionic Code v0.2 Release Summary",
          "",
          "All **Waves 0–3D** passed verification against [09-v02-roadmap.md](https://github.com/OpenAgentsInc/openagents).",
          "",
          "| Profile | Suites | Tests | Purity Gate |",
          "| :--- | ---: | ---: | :--- |",
          "| `test:local` | 72 | 522 | 0 forbidden modules |",
          "| `test:cloud` | 77 | 590 | Preserved for v0.3+ |",
          "| `test:dev` | 73 | 544 | `tbench` dev-only |",
          "",
          "```ts",
          "const endpoint = resolveLocalEndpoint('http://127.0.0.1:8093/v1')",
          "console.log('Local Psionic ready:', endpoint.origin)",
          "```"
        ].join("\n")
      })
      container.add(md)
    }
  },
  {
    id: "markdown-latex-math",
    title: "Markdown LaTeX Math (2D Display & Currency-Safe Inline)",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 5",
    description:
      "Pure @opentui/core 2D Unicode display equations (fractions, radicals, integrals, matrices) and inline $...$ / \\(...\\) math while keeping prose currency ($10.00 to $25.00) and `$PATH` code spans untouched.",
    checklist: [
      "2D fractions, square roots, integrals, and matrices align cleanly across rows",
      "Inline math ($E = mc^2$, \\(\\alpha + \\beta\\)) renders in-line without breaking prose",
      "Prose dollar amounts ($10.00 to $25.00) and `$PATH` / `$HOME` spans remain literal",
      "Wide equations stay clipped/scrollable inside narrow 76-col viewports without overflow"
    ],
    mount: (renderer, container, theme) => {
      container.padding = 1
      const syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
      const md = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
        id: "md-latex-review",
        streaming: false,
        content: [
          "## Quantization & Attention Math ($\\mathbb{R}^d$)",
          "",
          "Inline energy $E = mc^2$, scale $\\frac{1}{\\sqrt{d_k}}$, and angle \\(\\alpha + \\beta \\le \\pi\\).",
          "",
          "Hardware budget: Costs $10.00 to $25.00 ($100 and $200 tiers) with `$PATH` and `$HOME` intact.",
          "",
          "```math",
          "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
          "```",
          "",
          "$$",
          "\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}, \\quad A = \\begin{pmatrix} a_{11} & a_{12} \\\\ a_{21} & a_{22} \\end{pmatrix}",
          "$$"
        ].join("\n")
      })
      container.add(md)
    }
  },
  {
    id: "markdown-mermaid-diagrams",
    title: "Markdown Mermaid Diagrams (Flowchart, Sequence & State)",
    category: "Transcript, Diffs & Tools",
    wave: "Wave 5",
    description:
      "Pure @opentui/core terminal Mermaid renderer supporting responsive flowcharts, sequence diagrams, and state machines with Darklit v2 semantic palette tokens.",
    checklist: [
      "Horizontal flowchart folds responsively inside narrow 76-col viewports",
      "Sequence diagram lifelines, arrows, and labels align cleanly in terminal cells",
      "State diagram transitions and borders preserve contrast in Darklit, Light, and Daltonized themes"
    ],
    mount: (renderer, container, theme) => {
      container.padding = 1
      const syntaxStyle = createPsionicSyntaxStyle(renderer.nativeScene, theme)
      const md = createPsionicMarkdownRenderable(renderer, syntaxStyle, theme, {
        id: "md-mermaid-review",
        streaming: false,
        content: [
          "## Local Turn Execution Pipeline",
          "",
          "```mermaid",
          "flowchart LR",
          "  Prompt[User Prompt] --> Loop[Agent Loop] --> PQ4A[Local Qwen4 PQ4A] --> Tools[Tool Dispatch]",
          "```",
          "",
          "```mermaid",
          "sequenceDiagram",
          "  participant TUI as OpenTUI",
          "  participant Engine as Effect Loop",
          "  TUI->>Engine: submitTurn(prompt)",
          "  Engine-->>TUI: streamDelta(tokens)",
          "```",
          "",
          "```mermaid",
          "stateDiagram-v2",
          "  direction LR",
          "  [*] --> Idle",
          "  Idle --> Streaming: prompt",
          "  Streaming --> Idle: complete",
          "```"
        ].join("\n")
      })
      container.add(md)
    }
  },

  // =========================================================================
  // Category 3: Blocking Approvals & Flows (Wave 1H)
  // =========================================================================
  {
    id: "trust-dialog",
    title: "Workspace Trust Dialog (Blocking Gate)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Blocking OpenTUI Workspace Trust gate listing detected .mcp.json servers, project settings, and hooks before executing workspace configuration.",
    checklist: [
      "Clearly lists detected .mcp.json, settings, and hooks with risk badges",
      "Primary 'Yes, I trust this folder' vs 'No, exit / safe mode' options are unmistakable",
      "Cannot be accidentally dismissed without explicit choice"
    ],
    mount: (renderer, container, theme) => {
      const desc = createTrustDialogDescriptor({
        cwd: FIXTURE_CWD,
        artifacts: {
          hasRepoMcpConfig: true,
          hasRepoSettings: true,
          hasRepoHooks: true,
          detectedPaths: [
            `${FIXTURE_CWD}/.mcp.json`,
            `${FIXTURE_CWD}/.openagents/settings.json`,
            `${FIXTURE_CWD}/.openagents/hooks.json`
          ]
        },
        allowSafeMode: true
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderTrustDialog)
    }
  },
  {
    id: "approval-bash-ast",
    title: "Rich Approval Panel (Compound AST + Destructive + Explainer)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Compound bash command parsed via shell AST lexer showing destructive warning, Ctrl+E explainer panel, Ctrl+D debug info, and Tab amend feedback.",
    checklist: [
      "Compound subcommands (`git status` and `rm -rf dist`) are clearly surfaced",
      "Destructive warning banner stands out clearly",
      "Tab amend, Ctrl+E explainer, and Shift+Tab hints are all visible and interactive"
    ],
    mount: (renderer, container, theme) => {
      const controller = new ApprovalQueueController({ now: () => FIXTURE_NOW_MS })
      void controller.enqueueStructured({
        toolName: "bash",
        summary: "git status --short && rm -rf dist/npm && bun scripts/build-npm.ts",
        rawArgs: JSON.stringify({
          command: "git status --short && rm -rf dist/npm && bun scripts/build-npm.ts"
        }),
        reason: "Contains recursive delete (`rm -rf`) in compound shell pipeline"
      })
      controller.handleKey({ name: "e", ctrl: true })
      const draw = (): void => {
        clearBox(container)
        renderApprovalPanel(renderer, container, theme, controller, { nowMs: FIXTURE_NOW_MS })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = controller.handleKey(key)
          if (res.handled) draw()
          return res.handled
        }
      }
    }
  },
  {
    id: "approval-edit-diff",
    title: "Rich Approval Panel (Edit w/ Inline Syntax Diff)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Per-tool approval dialog for an `edit` call displaying the inline Myers diff, persistent prefix allow rule preview, and Shift+Tab auto-accept edits option.",
    checklist: [
      "Inline diff inside approval panel is clean and unobstructed",
      "Yes / Always allow / No options + Tab feedback hint are easy to scan",
      "Fits cleanly without overflowing footer hints"
    ],
    mount: (renderer, container, theme) => {
      const controller = new ApprovalQueueController({ now: () => FIXTURE_NOW_MS })
      void controller.enqueueStructured({
        toolName: "edit",
        summary: "src/runtime/localInferenceGuard.ts",
        rawArgs: JSON.stringify({
          path: "src/runtime/localInferenceGuard.ts",
          oldString: FIXTURE_OLD_SOURCE,
          newString: FIXTURE_NEW_SOURCE
        }),
        reason: "Modify file in workspace"
      })
      const draw = (): void => {
        clearBox(container)
        renderApprovalPanel(renderer, container, theme, controller, { nowMs: FIXTURE_NOW_MS })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = controller.handleKey(key)
          if (res.handled) draw()
          return res.handled
        }
      }
    }
  },
  {
    id: "rewind-step1-timeline",
    title: "Visual Rewind Modal — Step 1 (Turn Timeline)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Esc+Esc / /rewind checkpoint timeline showing prior turns, prompt previews, and exact +N -M file diff statistics.",
    checklist: [
      "Turn numbers, prompt previews, and +N/-M badges align cleanly",
      "Arrow selection and Enter advance cleanly to Step 2 in Storybook",
      "Zero clipped text at 76 cols"
    ],
    mount: (renderer, container, theme) => {
      const desc = createRewindModalDescriptor({
        cwd: FIXTURE_CWD,
        items: [
          {
            snapshot: {
              id: "turn-3",
              turn: 3,
              transcriptHeadUuid: "u3",
              historyLengthBefore: 6,
              turnsBefore: 2,
              promptPreview: "Wire Wave 2C modal stack and Ctrl+O remount in chatApp.ts",
              startedAt: new Date(FIXTURE_NOW_MS - 3 * 60_000).toISOString(),
              committed: true,
              files: {}
            },
            diffStats: {
              targetTurn: 3,
              turnsCount: 1,
              filesChanged: 2,
              addedLines: 184,
              removedLines: 29,
              files: [
                {
                  filePath: `${FIXTURE_CWD}/src/tui/chatApp.ts`,
                  displayPath: "src/tui/chatApp.ts",
                  status: "modified",
                  addedLines: 162,
                  removedLines: 29
                },
                {
                  filePath: `${FIXTURE_CWD}/tests/w2c-chatapp-wiring.test.ts`,
                  displayPath: "tests/w2c-chatapp-wiring.test.ts",
                  status: "created",
                  addedLines: 22,
                  removedLines: 0
                }
              ],
              summary: "2 files · +184 -29"
            },
            selector: { kind: "turn-id", id: "turn-3", turn: 3 }
          },
          {
            snapshot: {
              id: "turn-2",
              turn: 2,
              transcriptHeadUuid: "u2",
              historyLengthBefore: 4,
              turnsBefore: 1,
              promptPreview: "Add loopback guard to localInferenceGuard.ts",
              startedAt: new Date(FIXTURE_NOW_MS - 11 * 60_000).toISOString(),
              committed: true,
              files: {}
            },
            diffStats: {
              targetTurn: 2,
              turnsCount: 2,
              filesChanged: 4,
              addedLines: 240,
              removedLines: 41,
              files: [],
              summary: "4 files · +240 -41"
            },
            selector: { kind: "turn-id", id: "turn-2", turn: 2 }
          },
          {
            snapshot: {
              id: "turn-1",
              turn: 1,
              transcriptHeadUuid: "u1",
              historyLengthBefore: 0,
              turnsBefore: 0,
              promptPreview: "Initial session prompt: inspect v0.2 parity gaps",
              startedAt: new Date(FIXTURE_NOW_MS - 25 * 60_000).toISOString(),
              committed: true,
              files: {}
            },
            diffStats: {
              targetTurn: 1,
              turnsCount: 3,
              filesChanged: 5,
              addedLines: 312,
              removedLines: 55,
              files: [],
              summary: "5 files · +312 -55"
            },
            selector: { kind: "turn-id", id: "turn-1", turn: 1 }
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderRewindModal)
    }
  },
  {
    id: "rewind-step2-actions",
    title: "Visual Rewind Modal — Step 2 (4 Restore Modes)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Second step of RewindModal after selecting a checkpoint: Restore code + conversation, conversation only, code only, or Summarize from here.",
    checklist: [
      "All 4 restore modes + 'Summarize from here' are distinct and clear",
      "Affected files summary (+N -M) is visible before confirming",
      "Esc returns to Step 1 in interactive Storybook"
    ],
    mount: (renderer, container, theme) => {
      const desc = createRewindModalDescriptor({
        cwd: FIXTURE_CWD,
        items: [
          {
            snapshot: {
              id: "turn-2",
              turn: 2,
              transcriptHeadUuid: "u2",
              historyLengthBefore: 4,
              turnsBefore: 1,
              promptPreview: "Add loopback guard to localInferenceGuard.ts",
              startedAt: new Date(FIXTURE_NOW_MS - 11 * 60_000).toISOString(),
              committed: true,
              files: {}
            },
            diffStats: {
              targetTurn: 2,
              turnsCount: 2,
              filesChanged: 3,
              addedLines: 88,
              removedLines: 14,
              files: [
                {
                  filePath: `${FIXTURE_CWD}/src/runtime/localInferenceGuard.ts`,
                  displayPath: "src/runtime/localInferenceGuard.ts",
                  status: "modified",
                  addedLines: 52,
                  removedLines: 9
                }
              ],
              summary: "3 files · +88 -14"
            },
            selector: { kind: "turn-id", id: "turn-2", turn: 2 }
          }
        ]
      })
      desc.controller.handleKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
      return mountDescriptorStory(renderer, container, theme, desc, renderRewindModal)
    }
  },
  {
    id: "question-modal",
    title: "AskUserQuestion Tabbed Modal (50/50 Markdown Preview)",
    category: "Blocking Approvals & Flows",
    wave: "Wave 1H",
    description:
      "Multi-question tabbed modal featuring radio options, multi-select checkboxes, 50/50 split Markdown PreviewBox, inline 'Other' text entry, and final Submit review tab.",
    checklist: [
      "Tab bar clearly shows question headers + Submit review tab",
      "50/50 Markdown PreviewBox renders cleanly alongside options at 120 cols",
      "Inline 'Other' option & Ctrl+G hint are clearly presented"
    ],
    mount: (renderer, container, theme) => {
      const desc = createQuestionModalDescriptor({
        request: {
          questions: [
            {
              header: "Visual Review",
              question: "Which review workflow should be default for admins?",
              options: [
                {
                  label: "HTML Contact Sheet + Storybook",
                  description: "Generate static true-color HTML + interactive terminal launcher",
                  markdown:
                    "### Combined Review Workbench\n- **HTML Gallery:** review all 43 states across 6 themes & 2 widths in 5 min.\n- **Storybook:** test real keyboard focus, Tab/Esc, and live resize."
                },
                {
                  label: "Terminal Storybook Only",
                  description: "Interactive OpenTUI session only",
                  markdown: "### Terminal Only\nFast keyboard walkthrough inside your local terminal."
                }
              ]
            },
            {
              header: "Themes",
              question: "Which themes should be captured by default?",
              multiSelect: true,
              options: [
                { label: "Psionic Dark (Default)", description: "Primary #000000 theme" },
                { label: "Light", description: "Daylight terminal palette" },
                { label: "Dark Daltonized", description: "Colorblind-safe palette" },
                { label: "Dark ANSI-16", description: "Basic 16-color terminal fallback" }
              ]
            }
          ]
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderQuestionModal)
    }
  },

  // =========================================================================
  // Category 4: Core Pickers & Diagnostics (Wave 3A & 3B)
  // =========================================================================
  {
    id: "config-modal",
    title: "/config — 3-Tab Modal (Status | Config | Usage)",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Unified 3-tab /config modal covering Status, 20+ editable Config settings (with revert-on-Esc), and Local Psionic Usage metrics (zero cloud USD pricing).",
    checklist: [
      "Tab bar switches cleanly between Status, Config, and Usage (Tab / ← →)",
      "Usage tab displays local token throughput & cache stats (no bogus cloud USD)",
      "Scope badge and revert-on-Esc footer hints are readable"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createConfigModalDescriptor({
        initialTab: "config",
        scope: "projectSettings",
        statusInfo: {
          version: "0.2.0",
          sessionId: "sess_91a4b2",
          cwd: FIXTURE_CWD,
          model: "psionic/qwen4-27b-pq4a",
          provider: "psionic-pq4a",
          endpoint: "http://127.0.0.1:8093/v1",
          endpointHealthy: true,
          gitBranch: "main",
          permissionMode: "ask",
          mcpConnectedCount: 2,
          mcpTotalCount: 3,
          activeSkillsCount: 5,
          workspaceTrusted: true
        },
        usageInfo: {
          inputTokens: 148_200,
          outputTokens: 19_450,
          cachedInputTokens: 112_800,
          reasoningTokens: 8_310,
          turns: 14,
          toolCalls: 41,
          subagentRuns: 3,
          sessionDurationMs: 1_920_000,
          inferenceDurationMs: 248_000,
          avgTokensPerSec: 78.4,
          peakTokensPerSec: 104.2,
          contextUsedTokens: 64_200,
          contextWindowTokens: 131_072,
          models: [
            {
              model: "psionic/qwen4-27b-pq4a",
              provider: "psionic-pq4a",
              inputTokens: 148_200,
              outputTokens: 19_450,
              cachedInputTokens: 112_800,
              turns: 14
            }
          ]
        }
      })
      const draw = (): void => {
        clearBox(container)
        renderConfigModal(renderer, container, theme, {
          controller: desc.controller,
          viewportWidth: width,
          viewportHeight: height
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "model-effort-slider",
    title: "/model Picker w/ Inline ←/→ Effort Slider",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Local Psionic-only /model picker with live ←/→ reasoning effort slider (low | medium | high | max), usable even mid-stream.",
    checklist: [
      "Only local Psionic models appear (no Cloud/BYOK/Ollama/LM Studio)",
      "Inline ←/→ effort slider renders clearly and responds to arrow keys",
      "Active model badge and context limit metadata are clear"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createModelPickerModalDescriptor({
        models: FIXTURE_MODELS,
        activeModel: { id: "psionic/qwen4-27b-pq4a", baseUrl: "http://127.0.0.1:8093/v1" },
        effortLevel: "high"
      })
      const draw = (): void => {
        clearBox(container)
        renderInteractivePicker(renderer, container, theme, {
          state: desc.controller.getState(),
          viewportWidth: width,
          viewportHeight: height,
          onSelectItem: () => {}
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "permissions-modal",
    title: "/permissions — 5-Tab Rule & Workspace Manager",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "5-tab /permissions modal (Allow | Ask | Deny | Workspace | Mode) showing scoped permission rules, add/delete actions, and additional directories.",
    checklist: [
      "All 5 tabs are cleanly laid out and keyboard-navigable",
      "Rule tool/pattern/scope columns align without overlap",
      "Action hints for adding/removing rules are legible"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createPermissionsModalDescriptor({
        cwd: FIXTURE_CWD,
        homeDir: FIXTURE_HOME,
        currentMode: "ask",
        rules: FIXTURE_PERMISSION_RULES,
        additionalDirectories: ["/Users/admin/work/psionic", "/Users/admin/work/coax"],
        persistToDisk: false
      })
      const draw = (): void => {
        clearBox(container)
        renderPermissionsModal(renderer, container, theme, {
          controller: desc.controller,
          viewportWidth: width,
          viewportHeight: height
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "tasks-modal",
    title: "/tasks — Background Tasks & Live Output Tail",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Interactive /tasks manager displaying running background shells, subagents, live output tail pane, and x/k kill controls.",
    checklist: [
      "Status badges (running / completed / failed) are immediately scannable",
      "Output tail pane renders cleanly alongside task list",
      "x/k kill and clear-finished hints are clearly visible"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createTasksModalDescriptor({
        nowMs: FIXTURE_NOW_MS,
        entries: [
          {
            id: "bg_vitest_1",
            kind: "local_bash",
            status: "running",
            label: "pnpm --dir apps/psionic-code test:local",
            detail: "Running 72 local test suites",
            pid: 48219,
            startedAt: FIXTURE_NOW_MS - 19_400,
            outputLines: [
              " ✓ tests/w0-local-purity.test.ts (14 tests) 180ms",
              " ✓ tests/w1a-compaction-restoration.test.ts (16 tests) 95ms",
              " ✓ tests/w1b-workspace-tools-and-shell-ast.test.ts (28 tests) 210ms",
              " ❯ tests/w2b-session-runtime.test.ts..."
            ]
          },
          {
            id: "sub_audit_2",
            kind: "subagent",
            status: "completed",
            label: "purity-audit (psionic/inkling-9b-metal)",
            detail: "Verified 0 cloud strings across 588 bundled inputs",
            startedAt: FIXTURE_NOW_MS - 64_000,
            finishedAt: FIXTURE_NOW_MS - 41_000,
            exitCode: 0,
            model: "psionic/inkling-9b-metal",
            tokensUsed: 4_820,
            outputLines: ["purity-receipt.json: PASS (0 forbidden modules, 0 forbidden strings)"]
          },
          {
            id: "bg_lsp_3",
            kind: "local_bash",
            status: "failed",
            label: "mcp-server-sqlite --db ./tmp/dev.sqlite",
            detail: "Spawn failed",
            startedAt: FIXTURE_NOW_MS - 120_000,
            finishedAt: FIXTURE_NOW_MS - 119_500,
            exitCode: 127,
            error: "ENOENT: command not found",
            outputLines: ["sh: mcp-server-sqlite: command not found"]
          }
        ]
      })
      const draw = (): void => {
        clearBox(container)
        renderTasksModal(renderer, container, theme, {
          controller: desc.controller,
          viewportWidth: width,
          viewportHeight: height
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "diff-modal",
    title: "/diff — Workspace & Per-Turn Diff Viewer",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Two-pane /diff viewer switching between uncommitted changes, staged changes, and per-turn snapshots with live Myers diff rendering.",
    checklist: [
      "Source switcher (Uncommitted / Turn #2) and file list are crisp",
      "Diff pane renders line numbers, +/- tints, and word highlights cleanly",
      "Arrow & Tab pane navigation works smoothly in Storybook"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createDiffModalDescriptor({
        sources: [
          {
            id: "uncommitted",
            label: "Uncommitted",
            kind: "uncommitted",
            files: [
              {
                filePath: "src/runtime/localInferenceGuard.ts",
                language: "typescript",
                addedLines: 4,
                removedLines: 2,
                summary: "Added 4 lines, removed 2 lines",
                lines: FIXTURE_DIFF_LINES
              },
              {
                filePath: "scripts/sandbox-session.sh",
                addedLines: 28,
                removedLines: 0,
                summary: "Added 28 lines",
                lines: buildInlineDiffFromToolArgs(
                  "write",
                  JSON.stringify({
                    path: "scripts/sandbox-session.sh",
                    content: "#!/usr/bin/env bash\nset -euo pipefail\necho 'Sandbox ready'\n"
                  })
                )
              }
            ]
          },
          {
            id: "turn-2",
            label: "Turn #2",
            kind: "turn",
            turnNumber: 2,
            promptPreview: "Add loopback guard to localInferenceGuard.ts",
            files: [
              {
                filePath: "src/runtime/localInferenceGuard.ts",
                language: "typescript",
                addedLines: 4,
                removedLines: 2,
                summary: "Added 4 lines, removed 2 lines",
                lines: FIXTURE_DIFF_LINES
              }
            ]
          }
        ]
      })
      const draw = (): void => {
        clearBox(container)
        renderDiffModal(renderer, container, theme, {
          controller: desc.controller,
          viewportWidth: width,
          viewportHeight: height
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "copy-picker",
    title: "/copy — Response & Fenced Code-Block Picker",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Interactive /copy modal extracting assistant responses and individual fenced code blocks with live syntax preview before copying via unified clipboard.",
    checklist: [
      "Tabs separate full responses and extracted code blocks cleanly",
      "Preview pane clearly displays the exact snippet to be copied",
      "Line/character counts and language tags are visible"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const desc = createCopyPickerModalDescriptor({
        messages: FIXTURE_CHAT_HISTORY
      })
      const draw = (): void => {
        clearBox(container)
        renderCopyPickerModal(renderer, container, theme, {
          controller: desc.controller,
          viewportWidth: width,
          viewportHeight: height
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "resume-picker",
    title: "/resume — Deep-Body Search & Inline Rename Picker",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3A",
    description:
      "Upgraded /resume session picker with deep-body search, git branch filter (Ctrl+B), workspace toggle (Ctrl+W), and inline rename (Ctrl+R).",
    checklist: [
      "Session titles, relative timestamps, branches, and previews align cleanly",
      "Shortcut hints for Ctrl+B, Ctrl+W, and Ctrl+R are clearly displayed",
      "Selected row contrast works in all 6 themes"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const initialState = createResumePickerState({
        sessions: FIXTURE_SESSIONS
      })
      const desc = createResumePickerModalDescriptor({ initialState })
      const draw = (): void => {
        clearBox(container)
        renderResumePicker(renderer, container, theme, {
          state: desc.descriptor.getState(),
          cwd: FIXTURE_CWD,
          homeDir: FIXTURE_HOME,
          viewportWidth: width,
          viewportHeight: height,
          nowMs: FIXTURE_NOW_MS,
          onSelectSession: () => {}
        })
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "context-modal",
    title: "/context — 10×10 Colored Token-Budget Grid",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Visual /context breakdown featuring the 10×10 color-coded token occupancy grid (system prompt, tools, MCP, memory, conversation, autocompact buffer, free space).",
    checklist: [
      "10×10 colored token grid renders cleanly with distinct category colors",
      "Category breakdown table shows exact tokens and percentages",
      "Autocompact buffer & free space are clearly labeled"
    ],
    mount: (renderer, container, theme, { width, height }) => {
      const report = calculateContextBreakdown({
        contextWindowTokens: 131_072,
        model: "psionic/qwen4-27b-pq4a",
        provider: "psionic-pq4a",
        systemPrompt: 6_200,
        toolDefinitions: 9_800,
        mcpTools: 4_400,
        memoryInstructions: 5_100,
        messages: 38_700,
        autocompactBufferTokens: 19_660
      })
      const desc = createContextModalDescriptor({ report, cols: width, rows: height })
      return mountDescriptorStory(renderer, container, theme, desc, renderContextModal)
    }
  },
  {
    id: "doctor-modal",
    title: "/doctor — Pass / Warn / Fail Diagnostics Screen",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Interactive /doctor diagnostic modal verifying local Psionic servers, Decision-8B, ripgrep, git, AGENTS.md size, and MCP health with expandable fix hints.",
    checklist: [
      "Pass / Warn / Fail summary counts and color badges are crisp",
      "Failed check expands by default showing root cause & remediation hint",
      "Filter toggles (all / issues) and re-run shortcut work in Storybook"
    ],
    mount: (renderer, container, theme) => {
      const desc = createDoctorModalDescriptor({
        initialReport: FIXTURE_DOCTOR_REPORT,
        expandFailedByDefault: true
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderDoctorModal)
    }
  },
  {
    id: "shortcut-overlay",
    title: "? Instant Shortcut Overlay",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Instant `?` keyboard shortcut reference sheet grouped by context (Global, Composer, Transcript, Modals) with keybinding conflict warnings.",
    checklist: [
      "Shortcut keycaps and descriptions align cleanly into columns",
      "Updated Ctrl+X picker chords (not Ctrl+K) are shown accurately",
      "Scrollable and legible at both 120 and 76 cols"
    ],
    mount: (renderer, container, theme, { width }) => {
      const desc = createShortcutOverlayDescriptor({ cols: width })
      return mountDescriptorStory(renderer, container, theme, desc, renderShortcutOverlay)
    }
  },
  {
    id: "help-modal",
    title: "/help — 3-Tab General / Commands / Custom Modal",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Unified 3-tab /help modal with searchable built-in slash commands, keyboard quickstart, and discovered custom commands/skills.",
    checklist: [
      "All 3 tabs (General | Commands | Custom) switch cleanly",
      "Built-in local v0.2 commands appear (zero cloud /login /provider commands)",
      "Live search filter narrows commands in Storybook"
    ],
    mount: (renderer, container, theme) => {
      const desc = createHelpModalDescriptor({
        initialTab: "commands",
        commands: FIXTURE_COMMANDS
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderHelpModal)
    }
  },
  {
    id: "btw-modal",
    title: "/btw — Ephemeral Side-Question Overlay",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Non-polluting /btw side-question modal allowing quick local-model lookups without modifying the main conversation history.",
    checklist: [
      "Clearly marked as ephemeral / does not pollute main session history",
      "Question prompt and streamed answer body have clear visual separation",
      "Copy & Esc dismiss hints are visible"
    ],
    mount: (renderer, container, theme) => {
      let draw: (() => void) | undefined
      const desc = createBtwModalDescriptor({
        initialQuestion: "What flag prevents bun build --compile from bundling cloud modules?",
        autoStart: true,
        onChange: () => draw?.(),
        runQuery: async (_question, callbacks) => {
          const answer =
            "Pass `--conditions=default` (omitting `psionic-cloud`) and `--define __PSIONIC_FEATURE_CLOUD__=false`. `#capabilities/cloud` resolves to `cloud.disabled.ts` and Bun dead-code-eliminates all cloud imports."
          callbacks.onDelta(answer)
          return answer
        }
      })
      draw = () => {
        clearBox(container)
        renderBtwModal(renderer, container, theme, desc.descriptor.getState())
      }
      draw()
      return {
        handleKey: (key) => {
          const res = desc.descriptor.handleKey(key)
          if (res.handled) {
            draw?.()
            return true
          }
          return false
        }
      }
    }
  },
  {
    id: "mcp-manager",
    title: "/mcp — Multi-Level Server / Tool / Resource / OAuth Manager",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Interactive /mcp manager showing connected stdio servers, HTTP servers needing OAuth, errored servers, and drill-down into tools & resources.",
    checklist: [
      "Connected, needs-auth, and error server states have clear visual badges",
      "Transport (stdio/http), scope (project/user), and tool counts align cleanly",
      "Enter drills into server details/tools/resources in Storybook"
    ],
    mount: (renderer, container, theme) => {
      const desc = createMcpManagerModalDescriptor({
        manager: createMockMcpManager(),
        cwd: FIXTURE_CWD,
        homeDir: FIXTURE_HOME
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderMcpManagerModal)
    }
  },
  {
    id: "elicitation-modal",
    title: "MCP Elicitation Modal (JSON-Schema Form)",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 3B",
    description:
      "Interactive MCP elicitation dialog rendering dynamic JSON-Schema fields (text, boolean, enum) requested by an MCP server mid-tool-call.",
    checklist: [
      "Server name and elicitation message are unmistakably attributed",
      "Form fields (string, enum, boolean) show types, defaults, and required markers",
      "Accept / Decline / Cancel controls are clear and interactive"
    ],
    mount: (renderer, container, theme) => {
      const desc = createElicitationModalDescriptor({
        request: {
          mode: "form",
          serverName: "github-local",
          message: "Select target release branch and draft option before creating release notes.",
          requestedSchema: {
            type: "object",
            required: ["tag", "targetBranch"],
            properties: {
              tag: { type: "string", title: "Release Tag", default: "v0.2.0" },
              targetBranch: {
                type: "string",
                title: "Target Branch",
                enum: ["main", "release/0.2"],
                default: "main"
              },
              draft: { type: "boolean", title: "Create as Draft", default: true }
            }
          }
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderElicitationModal)
    }
  },

  // =========================================================================
  // Category 5: Management Modals (Wave 3D)
  // =========================================================================
  {
    id: "hooks-modal",
    title: "/hooks — Lifecycle Hook CRUD Inspector",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Interactive /hooks modal organizing command, prompt, agent, and HTTP hooks across lifecycle events with async badges and add/delete controls.",
    checklist: [
      "Lifecycle event list & configured hook rows are cleanly structured",
      "Command / Prompt / HTTP types and `async` badges stand out",
      "Add / delete / dry-run footer hints are legible"
    ],
    mount: (renderer, container, theme) => {
      const desc = createHooksModalDescriptor({
        hooks: FIXTURE_HOOKS,
        cwd: FIXTURE_CWD,
        sessionId: "sess_91a4b2"
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderHooksModal)
    }
  },
  {
    id: "agents-modal",
    title: "/agents — Subagent Profiles & Create Wizard",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Interactive /agents modal listing built-in and custom subagent profiles with tool allowlists, local Psionic model inheritance, and Create-Agent wizard.",
    checklist: [
      "Built-in and custom agent profiles clearly show model & tool scope",
      "Create wizard tab launches cleanly in Storybook",
      "Local Psionic model inheritance is shown (no cloud models)"
    ],
    mount: (renderer, container, theme) => {
      const desc = createAgentsModalDescriptor({
        cwd: FIXTURE_CWD,
        homeDir: FIXTURE_HOME,
        customProfiles: [
          {
            name: "purity-auditor",
            description: "Inspects bundle imports and strings against v0.2 purity rules",
            model: "inherit",
            allowedTools: ["read", "grep", "glob", "bash"],
            tier: "project",
            filePath: `${FIXTURE_CWD}/.psionic/agents/purity-auditor.md`,
            realPath: `${FIXTURE_CWD}/.psionic/agents/purity-auditor.md`,
            systemPrompt: "Verify 0 cloud or third-party inference imports in shipped artifacts."
          }
        ],
        builtins: [
          {
            name: "explorer",
            description: "Fast read-only codebase search & synthesis",
            readOnly: true,
            allowedTools: ["read", "grep", "glob"],
            model: "inherit (local Psionic)"
          },
          {
            name: "planner",
            description: "Architecture planning & risk analysis",
            readOnly: true,
            allowedTools: ["read", "grep", "glob"],
            model: "inherit (local Psionic)"
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderAgentsModal)
    }
  },
  {
    id: "skills-modal",
    title: "/skills — Discovered & Bundled Skills Browser",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Interactive /skills browser filtering project, user, and bundled SKILL.md workflows with live preview and one-key invocation.",
    checklist: [
      "Skill source badges (bundled / project / user) are distinct",
      "Preview pane renders skill description and trigger rules cleanly",
      "Search filter narrows skills live in Storybook"
    ],
    mount: (renderer, container, theme) => {
      const desc = createSkillsModalDescriptor({
        skills: [
          {
            name: "verify",
            description: "Run typecheck, targeted suites, and real E2E verification before pushing",
            source: "bundled",
            skillPath: "bundled://verify/SKILL.md",
            content: "# Verify Skill\n1. Run `pnpm check`.\n2. Run targeted unit tests.\n3. Verify real runtime output."
          },
          {
            name: "simplify",
            description: "Review recent diff for dead code, duplication, and clarity wins",
            source: "bundled",
            skillPath: "bundled://simplify/SKILL.md",
            content: "# Simplify Skill\nAudit changed files and tighten abstractions without changing behavior."
          },
          {
            name: "effect",
            description: "Production Effect v4 services, layers, schemas, and error handling",
            source: "workspace",
            skillPath: `${FIXTURE_CWD}/.agents/skills/effect/SKILL.md`,
            content: "# Effect v4 Skill\nUse ServiceMap.Service, Layer.effect, and Schema.TaggedErrorClass."
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderSkillsModal)
    }
  },
  {
    id: "memory-modal",
    title: "/memory — Instruction Hierarchy & Auto-Memory Manager",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Interactive /memory modal showing the loaded instruction file hierarchy (AGENTS.md, local overrides, auto-memory records) with $EDITOR launch and auto-memory toggle.",
    checklist: [
      "Hierarchy order (global → repo → local → auto-memory) is obvious",
      "File sizes and token estimates are clearly visible",
      "Auto-memory toggle and $EDITOR hints are crisp"
    ],
    mount: (renderer, container, theme) => {
      const desc = createMemoryModalDescriptor({
        cwd: FIXTURE_CWD,
        homeDir: FIXTURE_HOME,
        autoMemoryEnabled: true,
        autoMemoryDir: "/Users/admin/.openagents/psionic-code/memory/openagents",
        hierarchyEntries: [
          {
            id: "mem-repo",
            label: "Repository AGENTS.md",
            filePath: `${FIXTURE_CWD}/AGENTS.md`,
            category: "project",
            exists: true,
            bytes: 18_420,
            estimatedTokens: 4_605,
            largeAdvisory: true
          },
          {
            id: "mem-local",
            label: "Local AGENTS.local.md",
            filePath: `${FIXTURE_CWD}/AGENTS.local.md`,
            category: "nested",
            exists: false,
            bytes: 0,
            estimatedTokens: 0,
            largeAdvisory: false
          },
          {
            id: "mem-user",
            label: "User Global Instructions",
            filePath: "/Users/admin/.openagents/psionic-code/AGENTS.md",
            category: "user",
            exists: true,
            bytes: 2_140,
            estimatedTokens: 535,
            largeAdvisory: false
          }
        ],
        autoMemoryEntries: [
          {
            id: "mem-auto-1",
            label: "v0.2 Purity Gate Notes",
            filePath: "/Users/admin/.openagents/psionic-code/memory/openagents/purity.md",
            category: "auto",
            exists: true,
            bytes: 1_280,
            estimatedTokens: 320,
            largeAdvisory: false
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderMemoryModal)
    }
  },
  {
    id: "team-modal",
    title: "/team — Multi-Agent Team Coordinator & Mailbox",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Multi-tab /team modal showing active parallel workers, task statuses, and inter-agent mailbox messages.",
    checklist: [
      "Members, Tasks, and Mailbox tabs switch cleanly",
      "Worker states (running / idle / completed) and owned files are scannable",
      "Stop/inspect hints are clear"
    ],
    mount: (renderer, container, theme) => {
      const desc = createTeamModalDescriptor({
        teamName: "psionic-v02-wave3",
        members: [
          {
            id: "3e",
            name: "worker-3e-renderers",
            role: "Tool Renderers",
            kind: "teammate",
            status: "running",
            model: "psionic/qwen4-27b-pq4a",
            turnCount: 6,
            toolCount: 19,
            tokenCount: 18_400,
            unreadMessages: 0,
            summary: "Splitting toolRenderers.ts"
          },
          {
            id: "3f",
            name: "worker-3f-transcript",
            role: "Transcript Window",
            kind: "teammate",
            status: "running",
            model: "psionic/qwen4-27b-pq4a",
            turnCount: 5,
            toolCount: 14,
            tokenCount: 14_200,
            unreadMessages: 1,
            summary: "Optimizing burst eviction"
          },
          {
            id: "3a",
            name: "worker-3a-modals",
            role: "Wave 3A Pickers",
            kind: "teammate",
            status: "completed",
            model: "psionic/qwen4-27b-pq4a",
            turnCount: 11,
            toolCount: 38,
            tokenCount: 41_900,
            unreadMessages: 0,
            summary: "Pushed e90a2aee26"
          }
        ],
        tasks: [
          { id: "t-3a", title: "Wave 3A interactive modals", status: "completed", owner: "worker-3a-modals" },
          { id: "t-3e", title: "Modularize TUI tool renderers", status: "in_progress", owner: "worker-3e-renderers" },
          { id: "t-4b", title: "Live PTY E2E & v0.2.0 ship gate", status: "pending", blockedBy: ["t-3e"] }
        ],
        mailbox: [
          {
            id: "m1",
            from: "worker-3a-modals",
            to: "coordinator",
            kind: "status",
            timestamp: new Date(FIXTURE_NOW_MS - 120_000).toISOString(),
            text: "Wave 3A merged cleanly on origin/main (e90a2aee26).",
            unread: true
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderTeamModal)
    }
  },
  {
    id: "export-modal",
    title: "/export — Markdown / JSON / ATIF Transcript Export",
    category: "Management Modals",
    wave: "Wave 3D",
    description:
      "Interactive /export modal supporting clipboard vs file output, Markdown/JSON/ATIF format toggles, secret redaction, and live output preview.",
    checklist: [
      "Destination, format, and redaction toggles are clear and interactive",
      "Preview accurately reflects chosen format",
      "File path input & confirm hints are readable"
    ],
    mount: (renderer, container, theme) => {
      const desc = createExportModalDescriptor({
        sessionId: "sess_91a4b2",
        cwd: FIXTURE_CWD,
        model: "psionic/qwen4-27b-pq4a",
        provider: "psionic-pq4a",
        history: FIXTURE_CHAT_HISTORY,
        initialDestination: "file",
        initialFormat: "markdown",
        redactSecrets: true,
        includeToolCalls: true
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderExportModal)
    }
  },

  // =========================================================================
  // Category 6: Safety Guards (Wave 3D)
  // =========================================================================
  {
    id: "guard-bypass-permissions",
    title: "Safety Guard — Bypass Permissions Confirmation",
    category: "Safety Guards",
    wave: "Wave 3D",
    description:
      "Explicit danger confirmation dialog required before entering `--dangerously-skip-permissions` / `bypassPermissions` mode.",
    checklist: [
      "High-contrast warning header & explicit consequences list",
      "Safe 'No, exit' option is default-selected to prevent accidental Enter",
      "Unmistakably distinct from routine approval dialogs"
    ],
    mount: (renderer, container, theme) => {
      const desc = createBypassPermissionsDialogDescriptor({
        currentMode: "ask",
        cwd: FIXTURE_CWD
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderBypassPermissionsDialog)
    }
  },
  {
    id: "guard-invalid-settings",
    title: "Safety Guard — Invalid Settings JSON Recovery",
    category: "Safety Guards",
    wave: "Wave 3D",
    description:
      "Recovery modal shown when `.psionic/settings.json` has syntax or schema errors, letting the user inspect errors, open in $EDITOR, or continue with safe defaults.",
    checklist: [
      "Every settings file path & schema error message is clearly listed",
      "Recovery actions (Continue without / Open in editor / Exit) are clear",
      "Long error lines wrap without breaking modal borders"
    ],
    mount: (renderer, container, theme) => {
      const desc = createInvalidSettingsDialogDescriptor({
        warnings: [
          {
            code: "malformed_json",
            layer: "project",
            filePath: `${FIXTURE_CWD}/.psionic/settings.json`,
            message: "Unexpected trailing comma at line 14, column 3"
          },
          {
            code: "invalid_inline_settings",
            layer: "user",
            filePath: "/Users/admin/.openagents/psionic-code/settings.json",
            message: "Unknown key 'cloudGatewayUrl' is ignored in v0.2 local-Psionic builds"
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderInvalidSettingsDialog)
    }
  },
  {
    id: "guard-mcp-multiselect",
    title: "Safety Guard — Project .mcp.json Server Multiselect",
    category: "Safety Guards",
    wave: "Wave 3D",
    description:
      "Checkbox multiselect approval gate for newly discovered project-scoped `.mcp.json` servers before spawning any server subprocess.",
    checklist: [
      "Space toggles individual servers cleanly; command/URL is visible for each",
      "Confirm / Reject All actions are unambiguous",
      "Config file path is shown in header"
    ],
    mount: (renderer, container, theme) => {
      const desc = createMCPServerMultiselectDialogDescriptor({
        configPath: `${FIXTURE_CWD}/.mcp.json`,
        servers: [
          {
            name: "github-local",
            transport: "stdio",
            target: "npx -y @modelcontextprotocol/server-github",
            sourcePath: `${FIXTURE_CWD}/.mcp.json`,
            preselected: true
          },
          {
            name: "docs-http",
            transport: "http",
            target: "https://mcp.example.internal/sse",
            sourcePath: `${FIXTURE_CWD}/.mcp.json`,
            preselected: false
          },
          {
            name: "sqlite-dev",
            transport: "stdio",
            target: "mcp-server-sqlite --db ./tmp/dev.sqlite",
            sourcePath: `${FIXTURE_CWD}/.mcp.json`,
            preselected: false
          }
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderMCPServerMultiselectDialog)
    }
  },
  {
    id: "guard-worktree-exit",
    title: "Safety Guard — Dirty Worktree Exit Confirmation",
    category: "Safety Guards",
    wave: "Wave 3D",
    description:
      "Safety guard triggered by `exit_worktree` when uncommitted or untracked changes remain in the temporary git worktree.",
    checklist: [
      "Worktree path, branch label, and `git status` dirty files are clearly shown",
      "Keep worktree vs Discard changes options prevent accidental data loss",
      "Diff summary badge is clearly legible"
    ],
    mount: (renderer, container, theme) => {
      const desc = createWorktreeExitDialogDescriptor({
        worktreePath: "/Users/admin/work/oa-wt-feature-x",
        branchLabel: "worktree/feature-x",
        diffSummary: "3 modified, 1 untracked (+64 -11)",
        statusLines: [
          " M apps/psionic-code/src/tui/diff.ts",
          " M apps/psionic-code/src/tui/chatApp.ts",
          " M apps/psionic-code/tests/w1c-myers-diff.test.ts",
          "?? apps/psionic-code/scripts/visual-review/stories.ts"
        ]
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderWorktreeExitDialog)
    }
  },
  {
    id: "model-upgrade-available",
    title: "Model Upgrade — Outdated Base Checkpoint (PQ4A 1214 → 1217)",
    category: "Management Modals",
    wave: "Wave 4",
    description:
      "Non-blocking model upgrade screen shown when a previous supported checkpoint (PQ4A 1214 · v24_L11_24) is installed and PQ4A 1217 (v35_L11_24) is available, offering background download, remind later, or persistent ignore.",
    checklist: [
      "Clearly distinguishes Installed (PQ4A 1214 · previous supported) vs Latest (PQ4A 1217 · default)",
      "Shows 7-benchmark NVFP4 head-to-head scorecard and 0 B base GGUF reuse",
      "Background upgrade, Remind later, and Ignore options + /upgrade-model hint are scannable"
    ],
    mount: (renderer, container, theme) => {
      const desc = createModelUpgradeModalDescriptor({
        state: {
          phase: "upgrade-available",
          installedReleaseLabel: "PQ4A 1214",
          installedCheckpointTag: "v24_L11_24",
          installedSha256Prefix: "50236401a207",
          installedSupportNote: "Previous supported model",
          latestReleaseId: "pq4a-1217-v35",
          latestReleaseLabel: "PQ4A 1217",
          latestCheckpointTag: "v35_L11_24",
          latestSha256Prefix: "8872c9f5cadf",
          downloadSizeLabel: "86.3 MB",
          baseModelSummary: "Qwen4-35B-A3B Q4_K_M (32.9 GB · verified, 0 B re-download)",
          companionSummary: "DFlash2 B=8 ready"
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderModelUpgradeModal)
    }
  },
  {
    id: "model-upgrade-downloading",
    title: "Model Upgrade — Background Download in Progress",
    category: "Management Modals",
    wave: "Wave 4",
    description:
      "Live progress view while PQ4A 1217 (v35_L11_24) downloads and verifies SHA-256 in the background while the active session continues running on PQ4A 1214.",
    checklist: [
      "Progress bar, MB transferred/total, throughput, and CDN source are clear",
      "Explains Esc closes the dialog while background transfer continues uninterrupted",
      "Cancel download action is clearly separated"
    ],
    mount: (renderer, container, theme) => {
      const desc = createModelUpgradeModalDescriptor({
        state: {
          phase: "downloading",
          installedReleaseLabel: "PQ4A 1214",
          installedCheckpointTag: "v24_L11_24",
          installedSha256Prefix: "50236401a207",
          installedSupportNote: "Active for current turn",
          latestReleaseId: "pq4a-1217-v35",
          latestReleaseLabel: "PQ4A 1217",
          latestCheckpointTag: "v35_L11_24",
          latestSha256Prefix: "8872c9f5cadf",
          downloadSizeLabel: "86.3 MB",
          baseModelSummary: "Qwen4-35B-A3B Q4_K_M (32.9 GB · reused)",
          companionSummary: "DFlash2 B=8 ready",
          progress: {
            downloadedBytes: 57_888_948,
            totalBytes: 90_470_232,
            bytesPerSecond: 41_943_040,
            sourceLabel: "Hugging Face CDN",
            statusNote:
              "Session remains active on PQ4A 1214 — reloads 127.0.0.1:8093 automatically once SHA-256 verified & idle."
          }
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderModelUpgradeModal)
    }
  },
  {
    id: "model-upgrade-up-to-date",
    title: "Model Upgrade — Up to Date (/upgrade-model)",
    category: "Management Modals",
    wave: "Wave 4",
    description:
      "Status screen opened via `/upgrade-model` when the latest PQ4A 1217 (v35_L11_24) checkpoint and Qwen4-35B-A3B base weights are already installed and verified.",
    checklist: [
      "Green SHA-256 verified badge confirms PQ4A 1217 (v35_L11_24) is active",
      "Base GGUF shards and DFlash2 companion status are shown together",
      "Offers on-demand SHA-256 checksum re-verification"
    ],
    mount: (renderer, container, theme) => {
      const desc = createModelUpgradeModalDescriptor({
        state: {
          phase: "up-to-date",
          installedReleaseLabel: "PQ4A 1217",
          installedCheckpointTag: "v35_L11_24",
          installedSha256Prefix: "8872c9f5cadf",
          installedSupportNote: "Latest default model",
          latestReleaseId: "pq4a-1217-v35",
          latestReleaseLabel: "PQ4A 1217",
          latestCheckpointTag: "v35_L11_24",
          latestSha256Prefix: "8872c9f5cadf",
          downloadSizeLabel: "86.3 MB",
          baseModelSummary: "Qwen4-35B-A3B Q4_K_M (32.9 GB · 2/2 shards verified)",
          companionSummary: "DFlash2 B=8 (754 MB · verified)"
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderModelUpgradeModal)
    }
  },
  {
    id: "models-manager-all-in-one",
    title: "Models Manager (/models) — Loaded + Update + Partial Overview",
    category: "Management Modals",
    wave: "Wave 4",
    description:
      "Unified `/models` Local Models Manager showing loaded PQ4A (with PQ4A 1214 → 1217 background upgrade, unload RAM, re-download/verify, delete) alongside a partial Mistral 5 Nano download.",
    checklist: [
      "Shows live runtime (:8093), checkpoint upgrade (1214 → 1217), and 7-column scorecard",
      "Exposes Load, Unload RAM, Upgrade, Re-download/verify, Ignore, and Delete in one screen",
      "Displays sibling Mistral 5 Nano partial download percentage at a glance"
    ],
    mount: (renderer, container, theme) => {
      const desc = createModelsManagerModalDescriptor({
        catalog: {
          hardware: {
            platform: "darwin",
            arch: "arm64",
            backend: "metal",
            systemRamGB: 128,
            systemRamMB: 131_072,
            workingSetMB: 98_304,
            gpuVramTotalGB: 0,
            gpuVramTotalMB: 0,
            gpuVramFreeMB: 0,
            freeDiskBytes: 112_000_000_000,
            unifiedMemory: true
          },
          hardwareSummary: "Apple Metal · 128 GB RAM · 104.3 GB free disk",
          freeDiskBytes: 112_000_000_000,
          models: [
            {
              id: "local/pq4a",
              packId: "pq4a",
              displayName: "PQ4A — Psionic Qwen 4 Abliterated",
              shortName: "PQ4A 1217",
              architectureSummary: "Qwen4-35B-A3B MoE + L11–L24 Surgical LoRA + DFlash2 B=8",
              port: 8093,
              provider: "psionic-pq4a",
              state: "loaded",
              isActiveInSession: true,
              binaryReady: true,
              loadedProps: {
                modelId: "local/pq4a",
                activeLoraId: "pq4a",
                activeLoraPath: "/Users/admin/.openagents/models/qwen4-35b-a3b/psionic-surgical-lora/adapter_model.safetensors",
                dflashReady: true,
                draftK: 7,
                contextWindowTokens: 262_144,
                maxSlots: 1
              },
              checkpoint: {
                installedLabel: "PQ4A 1214",
                installedTag: "v24_L11_24",
                installedShaPrefix: "50236401a207",
                supportNote: "Previous supported model",
                latestReleaseId: "pq4a-1217-v35",
                latestLabel: "PQ4A 1217",
                latestTag: "v35_L11_24",
                latestShaPrefix: "8872c9f5cadf",
                upgradeAvailable: true,
                upgradeBytes: 90_470_232,
                ignored: false
              },
              disk: {
                dirPath: "/Users/admin/.openagents/models/qwen4-35b-a3b",
                onDiskBytes: 36_320_000_000,
                expectedBytes: 36_320_000_000,
                partialBytes: 0,
                partFileCount: 0,
                shardSummary: "Base GGUF verified (Qwen4-35B-A3B-Q4_K_M)",
                companionSummary: "DFlash2 B=8 ready"
              },
              hardwareFit: {
                compatible: true,
                summary: "Recommended (Q4_K_M · 33.8 GB)"
              }
            },
            {
              id: "local/mistral-5-nano",
              packId: "mistral-5-nano",
              displayName: "Mistral 5 Nano — NemoChonk 95B-A7B",
              shortName: "Mistral 5 Nano",
              architectureSummary: "95B total / 7B active MXFP4 Shortcut MoE · 32 GDP + 8 Sparse MQA",
              port: 8095,
              provider: "psionic-nemochonk",
              state: "partial",
              isActiveInSession: false,
              binaryReady: true,
              disk: {
                dirPath: "/Users/admin/.openagents/models/mistral-5-nano",
                onDiskBytes: 21_400_000_000,
                expectedBytes: 63_329_284_335,
                partialBytes: 21_400_000_000,
                partFileCount: 1,
                shardSummary: "1/4 shards complete · 19.9 GB / 59.0 GB on disk (resumable)",
                companionSummary: "262K Tekken v15 · Metal 4 GDP"
              },
              hardwareFit: {
                compatible: true,
                summary: "Fits 128 GB Apple Metal (59.0 GB)"
              }
            }
          ]
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderModelsManagerModal)
    }
  },
  {
    id: "models-manager-partial-resume",
    title: "Models Manager (/models) — Partial Download Resume & Delete",
    category: "Management Modals",
    wave: "Wave 4",
    description:
      "Unified `/models` screen focused on an incomplete Mistral 5 Nano download (.part file saved), offering HTTP Range resume, clean re-download, or delete.",
    checklist: [
      "Shows exact saved .part bytes (19.9 GB / 59.0 GB · 34%) and remaining download size",
      "Offers Resume download (Enter/d), Clean re-download (r), and Delete partial (x)",
      "Shows PQ4A 1217 loaded cleanly alongside"
    ],
    mount: (renderer, container, theme) => {
      const desc = createModelsManagerModalDescriptor({
        initialModelId: "local/mistral-5-nano",
        catalog: {
          hardware: {
            platform: "darwin",
            arch: "arm64",
            backend: "metal",
            systemRamGB: 128,
            systemRamMB: 131_072,
            workingSetMB: 98_304,
            gpuVramTotalGB: 0,
            gpuVramTotalMB: 0,
            gpuVramFreeMB: 0,
            freeDiskBytes: 112_000_000_000,
            unifiedMemory: true
          },
          hardwareSummary: "Apple Metal · 128 GB RAM · 104.3 GB free disk",
          freeDiskBytes: 112_000_000_000,
          models: [
            {
              id: "local/pq4a",
              packId: "pq4a",
              displayName: "PQ4A — Psionic Qwen 4 Abliterated",
              shortName: "PQ4A 1217",
              architectureSummary: "Qwen4-35B-A3B MoE + L11–L24 Surgical LoRA + DFlash2 B=8",
              port: 8093,
              provider: "psionic-pq4a",
              state: "loaded",
              isActiveInSession: true,
              binaryReady: true,
              checkpoint: {
                installedLabel: "PQ4A 1217",
                installedTag: "v35_L11_24",
                installedShaPrefix: "8872c9f5cadf",
                supportNote: "Latest default model",
                latestReleaseId: "pq4a-1217-v35",
                latestLabel: "PQ4A 1217",
                latestTag: "v35_L11_24",
                latestShaPrefix: "8872c9f5cadf",
                upgradeAvailable: false,
                upgradeBytes: 90_470_232,
                ignored: false
              },
              disk: {
                dirPath: "/Users/admin/.openagents/models/qwen4-35b-a3b",
                onDiskBytes: 36_320_000_000,
                expectedBytes: 36_320_000_000,
                partialBytes: 0,
                partFileCount: 0,
                shardSummary: "Base GGUF verified (Qwen4-35B-A3B-Q4_K_M)",
                companionSummary: "DFlash2 B=8 ready"
              },
              hardwareFit: {
                compatible: true,
                summary: "Recommended (Q4_K_M · 33.8 GB)"
              }
            },
            {
              id: "local/mistral-5-nano",
              packId: "mistral-5-nano",
              displayName: "Mistral 5 Nano — NemoChonk 95B-A7B",
              shortName: "Mistral 5 Nano",
              architectureSummary: "95B total / 7B active MXFP4 Shortcut MoE · 32 GDP + 8 Sparse MQA",
              port: 8095,
              provider: "psionic-nemochonk",
              state: "partial",
              isActiveInSession: false,
              binaryReady: true,
              disk: {
                dirPath: "/Users/admin/.openagents/models/mistral-5-nano",
                onDiskBytes: 21_400_000_000,
                expectedBytes: 63_329_284_335,
                partialBytes: 21_400_000_000,
                partFileCount: 1,
                shardSummary: "1/4 shards complete · 19.9 GB / 59.0 GB on disk (resumable)",
                companionSummary: "262K Tekken v15 · Metal 4 GDP"
              },
              hardwareFit: {
                compatible: true,
                summary: "Fits 128 GB Apple Metal (59.0 GB)"
              }
            }
          ]
        }
      })
      return mountDescriptorStory(renderer, container, theme, desc, renderModelsManagerModal)
    }
  },
  {
    id: "onboarding-base-models-multiselect",
    title: "First-Run Onboarding — Multi-Select Base Models (PQ4A 1217 + Mistral 5 Nano)",
    category: "Core Pickers & Diagnostics",
    wave: "Wave 4",
    description:
      "First-run base model selection screen letting users select PQ4A 1217, Mistral 5 Nano, or check both (`Space` / `a`) to download multiple base models up front.",
    checklist: [
      "Lists both PQ4A 1217 + DFlash2 and Mistral 5 Nano (NemoChonk 95B-A7B)",
      "Multi-download checkboxes ([✓]) and combined GB total update cleanly",
      "Notes that models can be switched, unloaded, or deleted anytime via /models"
    ],
    mount: (renderer, container, theme) => {
      const hw = {
        platform: "darwin" as const,
        arch: "arm64",
        backend: "metal",
        systemRamGB: 128,
        systemRamMB: 131_072,
        workingSetMB: 98_304,
        gpuVramTotalGB: 0,
        gpuVramTotalMB: 0,
        gpuVramFreeMB: 0,
        freeDiskBytes: 180_000_000_000,
        unifiedMemory: true
      }
      const baseRec = planFirstRunLocalPack(hw)
      const nanoPlanned = buildPlannedPack(MISTRAL_5_NANO_MODEL_PACK, MISTRAL_5_NANO_MXFP4_VARIANT)
      const rec =
        baseRec.tier === "pq4a-ready"
          ? {
              ...baseRec,
              primary: buildPlannedPack(PQ4A_MODEL_PACK, baseRec.primary.baseVariant),
              alternatives: [nanoPlanned]
            }
          : baseRec
      const controller = new OnboardingWizardController({
        hardware: hw,
        recommendation: rec,
        terminalReport: {
          terminalLabel: "ghostty 1.2.3",
          columns: 120,
          colorDepth: "truecolor",
          inTmux: false,
          screenMode: { screenMode: "alternate-screen", source: "default" },
          keyboardProtocol: { useKittyKeyboard: true, useModifyOtherKeys: false },
          probe: {
            responded: true,
            rawXtVersion: "ghostty 1.2.3",
            terminalName: "ghostty",
            terminalVersion: "1.2.3",
            isXtermJs: false,
            supportsOsc8: true,
            supportsKittyKeyboard: true,
            supportsOsc94: true
          },
          checks: [],
          hasWarnings: false
        },
        env: { COLORTERM: "truecolor" },
        initialTheme: theme === LIGHT_PSIONIC_THEME ? "light" : "dark",
        cloudEnabled: false
      })
      // Advance to step 3 ("model") and check both base models ('a')
      controller.handleKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
      controller.handleKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
      controller.handleKey({ name: "a", sequence: "a", ctrl: false, meta: false, shift: false })

      const draw = (): void => {
        clearBox(container)
        const cardWrap = new BoxRenderable(renderer, {
          width: "100%",
          flexDirection: "column",
          flexGrow: 0
        })
        container.add(cardWrap)
        renderOnboardingWizard(renderer, cardWrap, {
          ...controller.getState(),
          activeTheme: {
            name: "preview",
            tokens: theme,
            colorDepth: "truecolor"
          }
        })
      }
      draw()
      return {
        handleKey: (k) => {
          const res = controller.handleKey(k)
          if (res.handled) {
            draw()
            return true
          }
          return false
        }
      }
    }
  }
]
