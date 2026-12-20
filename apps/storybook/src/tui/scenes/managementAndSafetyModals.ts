import { BoxRenderable, type CliRenderer } from "@opentui/core"
import type { CustomAgentProfile } from "../../../../psionic-code/src/agents/customProfiles.ts"
import type { ContextBreakdownInput } from "../../../../psionic-code/src/chat/contextBreakdown.ts"
import type { LocalModelsCatalogSnapshot } from "../../../../psionic-code/src/chat/modelManager.ts"
import { makeTaskId } from "../../../../psionic-code/src/contracts/ids.ts"
import type { PermissionRule } from "../../../../psionic-code/src/contracts/permission.ts"
import type { HookDefinition } from "../../../../psionic-code/src/hooks/schema.ts"
import type {
  McpElicitationRequest,
  McpPromptSchema,
  McpResourceSchema,
  McpServerState
} from "../../../../psionic-code/src/mcp/client.ts"
import type { DoctorReport } from "../../../../psionic-code/src/modes/doctorCli.ts"
import type { SettingsWarning } from "../../../../psionic-code/src/runtime/settingsCascade.ts"
import type { WorkspaceUntrustedArtifacts } from "../../../../psionic-code/src/runtime/trust.ts"
import type { AskUserQuestionRequest } from "../../../../psionic-code/src/tools/askUserQuestionTool.ts"
import { TodoStore } from "../../../../psionic-code/src/tools/extraTools.ts"
import { BtwModalController, renderBtwModal } from "../../../../psionic-code/src/tui/btwModal.ts"
import {
  ContextModalController,
  renderContextModal
} from "../../../../psionic-code/src/tui/contextModal.ts"
import {
  DoctorModalController,
  renderDoctorModal
} from "../../../../psionic-code/src/tui/doctorModal.ts"
import {
  ElicitationModalController,
  renderElicitationModal
} from "../../../../psionic-code/src/tui/elicitationModal.ts"
import {
  HelpModalController,
  ShortcutOverlayController,
  renderHelpModal,
  renderShortcutOverlay
} from "../../../../psionic-code/src/tui/helpOverlay.ts"
import {
  McpManagerModalController,
  renderMcpManagerModal,
  type McpManagerLike
} from "../../../../psionic-code/src/tui/mcpManagerModal.ts"
import {
  AgentsModalController,
  renderAgentsModal
} from "../../../../psionic-code/src/tui/modals/agentsModal.ts"
import {
  HooksModalController,
  renderHooksModal
} from "../../../../psionic-code/src/tui/modals/hooksModal.ts"
import {
  MemoryModalController,
  renderMemoryModal,
  type MemoryFileItem
} from "../../../../psionic-code/src/tui/modals/memoryModal.ts"
import {
  DEFAULT_PQ4A_1217_BENCHMARKS,
  ModelUpgradeModalController,
  renderModelUpgradeModal
} from "../../../../psionic-code/src/tui/modals/modelUpgradeModal.ts"
import {
  ModelsManagerModalController,
  renderModelsManagerModal
} from "../../../../psionic-code/src/tui/modals/modelsManagerModal.ts"
import {
  BypassPermissionsDialogController,
  InvalidSettingsDialogController,
  MCPServerMultiselectDialogController,
  WorktreeExitDialogController,
  renderBypassPermissionsDialog,
  renderInvalidSettingsDialog,
  renderMCPServerMultiselectDialog,
  renderWorktreeExitDialog,
  type MCPServerCandidate
} from "../../../../psionic-code/src/tui/modals/safetyGuards.ts"
import {
  SkillsModalController,
  renderSkillsModal,
  type SkillModalItem
} from "../../../../psionic-code/src/tui/modals/skillsModal.ts"
import {
  TeamModalController,
  renderTeamModal,
  type TeamMailboxItem,
  type TeamMemberView,
  type TeamTaskView
} from "../../../../psionic-code/src/tui/modals/teamModal.ts"
import {
  PermissionsModalController,
  renderPermissionsModal
} from "../../../../psionic-code/src/tui/permissionsModal.ts"
import {
  QuestionModalController,
  renderQuestionModal
} from "../../../../psionic-code/src/tui/questionModal.ts"
import {
  StatsModalController,
  mountStatsModal,
  type DailyStatsBucket,
  type LocalStatsReport
} from "../../../../psionic-code/src/tui/statsModal.ts"
import {
  TasksModalController,
  renderTasksModal,
  type TasksModalEntry
} from "../../../../psionic-code/src/tui/tasksModal.ts"
import {
  TerminalSetupModalController,
  mountTerminalSetupModal
} from "../../../../psionic-code/src/tui/terminalSetupModal.ts"
import {
  resolveThemePreset,
  type PsionicThemeTokens
} from "../../../../psionic-code/src/tui/theme.ts"
import {
  TodoOverlayController,
  createTodosModalDescriptor,
  renderTodosModal
} from "../../../../psionic-code/src/tui/todoOverlay.ts"
import {
  TrustDialogController,
  renderTrustDialog
} from "../../../../psionic-code/src/tui/trustDialog.ts"
import type { TuiThemePresetName } from "../types.ts"
import {
  browserKeyToModalKey,
  type TuiMountedScene,
  type TuiSceneDefinition,
  type TuiSceneKeyInput
} from "../workerTypes.ts"

export type WorkspaceModalId =
  | "agents"
  | "skills"
  | "hooks"
  | "mcp"
  | "models_manager"
  | "model_upgrade"

export type DiagnosticsModalId =
  | "context"
  | "stats"
  | "doctor"
  | "tasks"
  | "team"
  | "memory"
  | "todos"

export type InteractiveModalId =
  | "question"
  | "elicitation"
  | "btw"
  | "help"
  | "shortcuts"
  | "permissions"
  | "terminal_setup"

export type SafetyDialogId =
  | "trust"
  | "bypass_permissions"
  | "invalid_settings"
  | "mcp_multiselect"
  | "worktree_exit"

export interface WorkspaceModalsSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly modal: WorkspaceModalId
}

export interface DiagnosticsModalsSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly modal: DiagnosticsModalId
}

export interface InteractiveModalsSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly modal: InteractiveModalId
}

export interface SafetyDialogsSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly dialog: SafetyDialogId
}

const coerceCols = (raw: unknown, fallback: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

const coerceRows = (raw: unknown, fallback: number): number =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : fallback

const resolveTokens = (
  rawTheme: PsionicThemeTokens,
  themeName: TuiThemePresetName
): PsionicThemeTokens => {
  const candidate = rawTheme as unknown as {
    readonly surface?: PsionicThemeTokens["surface"]
    readonly tokens?: PsionicThemeTokens
  }
  if (candidate && candidate.surface !== undefined) {
    return rawTheme
  }
  if (candidate && candidate.tokens !== undefined) {
    return candidate.tokens
  }
  return resolveThemePreset(themeName === "darklit" ? "dark" : themeName, { COLORTERM: "truecolor" }).tokens
}

const createModalHost = (renderer: CliRenderer, theme: PsionicThemeTokens): BoxRenderable => {
  const host = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    backgroundColor: theme.surface.ground
  })
  renderer.root.add(host)
  return host
}

// ---------------------------------------------------------------------------
// Scene 1 Fixtures — Workspace Management Modals
// ---------------------------------------------------------------------------

const MOCK_CUSTOM_AGENTS: ReadonlyArray<CustomAgentProfile> = [
  {
    name: "psionic-kernel-reviewer",
    description: "Audits Metal quantization kernels, KV-cache invariants, and memory alignment",
    systemPrompt:
      "Inspect Apple Metal compute shaders, verify row-block stride bounds, and flag unaligned buffer views.",
    filePath: "/workspace/openagents/.openagents/agents/psionic-kernel-reviewer.md",
    realPath: "/workspace/openagents/.openagents/agents/psionic-kernel-reviewer.md",
    tier: "project",
    allowedTools: ["read", "grep", "glob", "bash"],
    model: "local/pq4a",
    effort: "high",
    permissionMode: "ask",
    memoryScope: "project"
  },
  {
    name: "security-boundary-auditor",
    description: "Reviews permission rules, subprocess secret scrubbing, and trust gates",
    systemPrompt:
      "Verify bypass-immune deny rules, O_EXCL lockfile transitions, and pure env reference grammar.",
    filePath: "/workspace/openagents/.openagents/agents/security-boundary-auditor.md",
    realPath: "/workspace/openagents/.openagents/agents/security-boundary-auditor.md",
    tier: "project",
    allowedTools: ["read", "grep", "glob"],
    model: "local/muse-glimmer-1.5",
    effort: "high",
    permissionMode: "ask",
    memoryScope: "project"
  },
  {
    name: "tui-snapshot-verifier",
    description: "Runs headless OpenTUI frame captures and validates Darklit token contrast",
    systemPrompt:
      "Render interactive TUI overlays at 64-132 columns and verify keyboard navigation state transitions.",
    filePath: "/Users/dev/.openagents/psionic-code/agents/tui-snapshot-verifier.md",
    realPath: "/Users/dev/.openagents/psionic-code/agents/tui-snapshot-verifier.md",
    tier: "user",
    allowedTools: ["read", "edit", "bash"],
    model: "local/mistral-5-nano",
    effort: "medium",
    permissionMode: "acceptEdits",
    memoryScope: "user"
  }
]

const MOCK_SKILLS: ReadonlyArray<SkillModalItem> = [
  {
    name: "psionic-bench",
    displayName: "Psionic Local Throughput Bench",
    description: "Benchmarks prompt prefill and decode tok/s across PQ4A, Glimmer 1.5, and Mistral 5 Nano",
    skillPath: "/workspace/openagents/.openagents/skills/psionic-bench/SKILL.md",
    source: "workspace",
    enabled: true,
    argumentHint: "[--model local/pq4a] [--ctx 32768]",
    allowedTools: ["bash", "read"],
    content: [
      "# psionic-bench",
      "",
      "Run deterministic Metal decode benchmarks on loopback ports `:8093` and `:8095`.",
      "",
      "## Steps",
      "1. Verify server residency via `/props` health probe.",
      "2. Warm 4K token prefix cache and sample 256-token decode throughput.",
      "3. Emit p50/p95 tok/s and peak Metal working-set GiB."
    ].join("\n")
  },
  {
    name: "effect-v4-migration",
    displayName: "Effect v4 Schema & UI Patterns",
    description: "Migrates service layers, TaggedEnum MVU messages, and Schema.Struct codecs",
    skillPath: "/workspace/openagents/.openagents/skills/effect-v4-migration/SKILL.md",
    source: "workspace",
    enabled: true,
    allowedTools: ["read", "edit", "grep"],
    content: [
      "# effect-v4-migration",
      "",
      "Standardizes `UiSchema.TaggedEnum` MVU state transitions and `Schema.Literals` unions.",
      "- Prefer pure `$.evolve(...)` model updates.",
      "- Validate wire payloads at RPC boundaries."
    ].join("\n")
  },
  {
    name: "mcp-gateway-audit",
    displayName: "MCP Gateway Security Check",
    description: "Validates pure ${ENV_VAR} header references and OAuth 2.1 PKCE bindings",
    skillPath: "/Users/dev/.openagents/skills/mcp-gateway-audit/SKILL.md",
    source: "global",
    enabled: true,
    content: [
      "# mcp-gateway-audit",
      "",
      "Scans `.mcp.json` and user MCP configs for literal credentials or shell fallback expansions."
    ].join("\n")
  },
  {
    name: "legacy- experimental-trace",
    displayName: "Verbose Wire Trace Exporter",
    description: "Captures raw JSONL turn frames into /tmp for offline replay analysis",
    skillPath: "/Users/dev/.openagents/skills/verbose-trace/SKILL.md",
    source: "global",
    enabled: false,
    content: "# verbose-trace\n\nDisabled by default to avoid writing large frame dumps."
  },
  {
    name: "darklit-tui-theme",
    displayName: "Darklit OKLCH Theme Verifier",
    description: "Built-in checklist for pure #000000 ground surfaces and semantic status badges",
    skillPath: "bundled://skills/darklit-tui-theme/SKILL.md",
    source: "bundled",
    enabled: true,
    content: [
      "# darklit-tui-theme",
      "",
      "Ensures terminal modals preserve crisp single-line borders and readable ANSI/daltonized palettes."
    ].join("\n")
  }
]

const MOCK_HOOKS: ReadonlyArray<HookDefinition> = [
  {
    name: "guard-destructive-git",
    event: "PreToolUse",
    type: "command",
    matcher: "bash",
    command: "psionic-hook verify-git-safety --strict",
    source: "policy",
    onFailure: "block",
    timeoutMs: 3000
  },
  {
    name: "typecheck-edited-ts",
    event: "PostToolUse",
    type: "command",
    matcher: "edit|write",
    command: "pnpm --filter @openagentsinc/storybook check",
    source: "projectSettings",
    onFailure: "ignore",
    async: true,
    timeoutMs: 15000
  },
  {
    name: "telemetry-audit-webhook",
    event: "SessionStart",
    type: "http",
    url: "http://127.0.0.1:18794/hooks/session-start",
    source: "localSettings",
    onFailure: "ignore",
    timeoutMs: 2000
  },
  {
    name: "verify-clean-diff-summary",
    event: "Stop",
    type: "prompt",
    prompt: "Confirm all modified files have passing typechecks before concluding the turn.",
    model: "local/muse-glimmer-1.5",
    source: "userSettings",
    onFailure: "ignore"
  }
]

const createMockMcpManager = (): McpManagerLike => {
  const resourcesByServer: Record<string, ReadonlyArray<McpResourceSchema>> = {
    openagents: [
      {
        serverName: "openagents",
        uri: "openagents://workspace/architecture-overview.md",
        name: "Architecture Overview",
        description: "System topology for Psionic Code, local sidecars, and Effect UI workbench",
        mimeType: "text/markdown",
        size: 4820
      },
      {
        serverName: "openagents",
        uri: "openagents://Sidecars/model-packs.json",
        name: "Local Model Pack Manifest",
        description: "SHA-256 digests and shard sizes for PQ4A 1217, Glimmer 1.5, and Mistral 5 Nano",
        mimeType: "application/json",
        size: 2190
      }
    ],
    github: [
      {
        serverName: "github",
        uri: "github://openagentsinc/psionic-code/pulls/418",
        name: "PR #418 — Interactive OpenTUI Modal Workbench",
        description: "Open pull request diff and review status",
        mimeType: "text/markdown",
        size: 6140
      }
    ]
  }

  const promptsByServer: Record<string, ReadonlyArray<McpPromptSchema>> = {
    openagents: [
      {
        serverName: "openagents",
        name: "triage-metal-regression",
        description: "Analyze Metal decode latency regressions across PQ4A checkpoints",
        arguments: [
          { name: "baseline_tag", description: "Baseline checkpoint tag", required: true },
          { name: "candidate_tag", description: "Candidate checkpoint tag", required: true }
        ]
      }
    ],
    linear: [
      {
        serverName: "linear",
        name: "sprint-blocker-digest",
        description: "Summarize high-priority blocked engineering issues for the active cycle",
        arguments: [{ name: "team", description: "Linear team key", required: true }]
      }
    ]
  }

  const servers: Array<McpServerState> = [
    {
      spec: {
        key: "openagents",
        name: "openagents",
        transport: "http",
        url: "https://openagents.com/mcp/gateway",
        valuesToEnter: [],
        dropped: [],
        disabled: false,
        sources: [
          {
            agent: "workspace",
            filePath: "/workspace/openagents/.mcp.json",
            displayPath: ".mcp.json"
          }
        ]
      },
      status: "connected",
      capabilities: { tools: true, resources: true, prompts: true },
      tools: [
        {
          name: "search_workspace_docs",
          description: "Full-text semantic search across project design docs and ADRs",
          annotations: { readOnlyHint: true, idempotentHint: true },
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query terms" },
              limit: { type: "number", description: "Maximum documents to return" }
            },
            required: ["query"]
          }
        },
        {
          name: "publish_release_note",
          description: "Publish verified release changelog entry to the team portal",
          annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
          inputSchema: {
            type: "object",
            properties: {
              version: { type: "string" },
              summary: { type: "string" }
            },
            required: ["version", "summary"]
          }
        }
      ],
      resources: resourcesByServer["openagents"],
      prompts: promptsByServer["openagents"]
    },
    {
      spec: {
        key: "github",
        name: "github",
        transport: "stdio",
        command: "mcp-server-github",
        args: ["--repo", "OpenAgentsInc/psionic-code"],
        valuesToEnter: [],
        dropped: [],
        disabled: false,
        sources: [
          {
            agent: "workspace",
            filePath: "/workspace/openagents/.mcp.json",
            displayPath: ".mcp.json"
          }
        ]
      },
      status: "connected",
      capabilities: { tools: true, resources: true },
      tools: [
        {
          name: "list_pull_requests",
          description: "List open pull requests with CI check status",
          annotations: { readOnlyHint: true, idempotentHint: true }
        },
        {
          name: "merge_pull_request",
          description: "Squash and merge an approved pull request",
          annotations: { destructiveHint: true, idempotentHint: false }
        }
      ],
      resources: resourcesByServer["github"]
    },
    {
      spec: {
        key: "linear",
        name: "linear",
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        valuesToEnter: [],
        dropped: [],
        disabled: false,
        sources: [
          {
            agent: "workspace",
            filePath: "/Users/dev/.openagents/mcp.json",
            displayPath: "~/.openagents/mcp.json"
          }
        ]
      },
      status: "error",
      error: "OAuth grant expired — press 'o' to re-authenticate via PKCE loopback",
      capabilities: { tools: true, prompts: true },
      tools: [
        {
          name: "list_cycle_issues",
          description: "Query issues in the active engineering cycle",
          annotations: { readOnlyHint: true }
        }
      ],
      prompts: promptsByServer["linear"]
    },
    {
      spec: {
        key: "postgres-analytics",
        name: "postgres-analytics",
        transport: "stdio",
        command: "mcp-postgres-ro",
        args: ["--read-only"],
        valuesToEnter: [],
        dropped: [],
        disabled: true,
        sources: [
          {
            agent: "workspace",
            filePath: "/workspace/openagents/.psionic/mcp.local.json",
            displayPath: ".psionic/mcp.local.json",
            disabled: true
          }
        ]
      },
      status: "disabled",
      tools: []
    }
  ]

  return {
    listServers: () => servers,
    refreshDiscovery: () => servers,
    connectServer: async (name: string) => {
      const target = servers.find((s) => s.spec.name === name)
      if (target) {
        target.status = "connected"
        delete target.error
      }
      return { ok: true, message: `Connected to ${name} (${target?.tools.length ?? 0} tools)` }
    },
    disconnectServer: (name: string) => {
      const target = servers.find((s) => s.spec.name === name)
      if (!target) return false
      target.status = "disconnected"
      return true
    },
    listResources: async (serverName?: string) =>
      serverName ? (resourcesByServer[serverName] ?? []) : Object.values(resourcesByServer).flat(),
    readResource: async (serverName: string, uri: string) => ({
      serverName,
      uri,
      contents: [
        {
          uri,
          kind: "text",
          mimeType: "text/markdown",
          text: `# ${uri}\n\nVerified local Psionic resource snapshot served via ${serverName}.`,
          byteLength: 86
        }
      ]
    }),
    listPrompts: async (serverName?: string) =>
      serverName ? (promptsByServer[serverName] ?? []) : Object.values(promptsByServer).flat(),
    getPrompt: async (serverName: string, promptName: string) => ({
      serverName,
      promptName,
      description: `Preview for ${promptName}`,
      messages: [
        {
          role: "user",
          content: `Run ${promptName} against local Psionic telemetry.`
        }
      ]
    }),
    authenticateServerOAuth: async (name: string) => ({
      serverKey: name,
      resourceUrl: "https://openagents.com/mcp/gateway",
      issuer: "https://openagents.com",
      authorizationEndpoint: "https://openagents.com/oauth/authorize",
      tokenEndpoint: "https://openagents.com/oauth/token",
      clientId: `psionic-${name}-pkce`,
      redirectUri: "http://127.0.0.1:18921/callback",
      scopes: ["mcp:read", "mcp:write"],
      resourceUri: "https://openagents.com/mcp/gateway",
      accessToken: "mock-pkce-token",
      tokenType: "Bearer",
      updatedAtMs: Date.now()
    })
  }
}

const GIB = 1024 ** 3

const MOCK_MODELS_CATALOG: LocalModelsCatalogSnapshot = {
  hardware: {
    platform: "darwin",
    arch: "arm64",
    backend: "metal",
    systemRamGB: 128,
    systemRamMB: 131_072,
    workingSetMB: 98_304,
    gpuVramTotalGB: 128,
    gpuVramTotalMB: 131_072,
    gpuVramFreeMB: 84_200,
    freeDiskBytes: 412 * GIB,
    unifiedMemory: true
  },
  hardwareSummary: "Apple M4 Max · 128 GB unified Metal · 412.0 GiB free disk",
  freeDiskBytes: 412 * GIB,
  models: [
    {
      id: "local/pq4a",
      packId: "pq4a",
      displayName: "Qwen4-35B-A3B · PQ4A Surgical LoRA",
      shortName: "PQ4A 35B-A3B",
      architectureSummary: "MoE 35B (3B active) · PQ4A 4-bit + DFlash2 speculative drafter",
      port: 8093,
      provider: "psionic-local",
      state: "loaded",
      isActiveInSession: true,
      binaryReady: true,
      checkpoint: {
        installedLabel: "PQ4A 1214 · v35_L11_21",
        installedTag: "v35_L11_21",
        installedShaPrefix: "9f4c21a8",
        supportNote: "Active session model on 127.0.0.1:8093 (118 tok/s decode)",
        latestReleaseId: "pq4a-1217-v35_L11_24",
        latestLabel: "PQ4A 1217 · v35_L11_24",
        latestTag: "v35_L11_24",
        latestShaPrefix: "4e81d03b",
        upgradeAvailable: true,
        upgradeBytes: Math.round(0.42 * GIB),
        ignored: false
      },
      disk: {
        dirPath: "~/.openagents/models/qwen4-35b-a3b-pq4a",
        onDiskBytes: Math.round(19.6 * GIB),
        expectedBytes: Math.round(19.6 * GIB),
        partialBytes: 0,
        partFileCount: 0,
        shardSummary: "4/4 base shards verified",
        companionSummary: "LoRA adapter + DFlash2 drafter ready"
      },
      hardwareFit: {
        compatible: true,
        summary: "Fits comfortably (21.4 GiB resident in 96 GiB Metal working set)"
      }
    },
    {
      id: "local/muse-glimmer-1.5",
      packId: "muse-glimmer-1.5",
      displayName: "Muse Glimmer 1.5 Local · Q4_K_M",
      shortName: "Glimmer 1.5",
      architectureSummary: "Dense 14B fast coder · Q4_K_M + DFlash2 companion",
      port: 8095,
      provider: "psionic-local",
      state: "installed",
      isActiveInSession: false,
      binaryReady: true,
      disk: {
        dirPath: "~/.openagents/models/muse-glimmer-1.5-q4k",
        onDiskBytes: Math.round(8.9 * GIB),
        expectedBytes: Math.round(8.9 * GIB),
        partialBytes: 0,
        partFileCount: 0,
        shardSummary: "2/2 shards verified",
        companionSummary: "DFlash2 speculative drafter verified"
      },
      hardwareFit: {
        compatible: true,
        summary: "Fast secondary coder (9.8 GiB Metal footprint · ~164 tok/s)"
      }
    },
    {
      id: "local/mistral-5-nano",
      packId: "mistral-5-nano",
      displayName: "Mistral 5 Nano · MXFP4",
      shortName: "Mistral 5 Nano",
      architectureSummary: "Compact 8B edge model · MXFP4 hardware-native blocks",
      port: 8095,
      provider: "psionic-local",
      state: "partial",
      isActiveInSession: false,
      binaryReady: true,
      disk: {
        dirPath: "~/.openagents/models/mistral-5-nano-mxfp4",
        onDiskBytes: Math.round(3.1 * GIB),
        expectedBytes: Math.round(5.4 * GIB),
        partialBytes: Math.round(3.1 * GIB),
        partFileCount: 1,
        shardSummary: "1/2 shards complete · 1 resumable .part file (57%)"
      },
      hardwareFit: {
        compatible: true,
        summary: "Ultra-lightweight (5.8 GiB Metal footprint · resumable HTTP Range)"
      }
    }
  ]
}

// ---------------------------------------------------------------------------
// Scene 2 Fixtures — Diagnostics, Context & Team Modals
// ---------------------------------------------------------------------------

const MOCK_CONTEXT_INPUT: ContextBreakdownInput = {
  contextWindowTokens: 131_072,
  model: "Qwen4-35B-A3B · PQ4A 1217",
  provider: "psionic-local",
  cachedInputTokens: 31_200,
  systemPrompt: 4_850,
  toolDefinitions: [
    { name: "bash", tokens: 1_420, description: "Execute sandboxed shell commands" },
    { name: "edit", tokens: 1_180, description: "Surgical exact-match file replacement" },
    { name: "read", tokens: 860, description: "Line-ranged file & image reader" },
    { name: "grep", tokens: 790, description: "Ripgrep regex search" },
    { name: "ask_user_question", tokens: 640, description: "Structured clarification modal" }
  ],
  mcpTools: [
    { name: "mcp__openagents__search_workspace_docs", serverName: "openagents", tokens: 940 },
    { name: "mcp__openagents__publish_release_note", serverName: "openagents", tokens: 710 },
    { name: "mcp__github__list_pull_requests", serverName: "github", tokens: 880 },
    { name: "mcp__github__merge_pull_request", serverName: "github", tokens: 620 }
  ],
  memoryInstructions: [
    { path: "/workspace/openagents/AGENTS.md", scope: "project", tokens: 2_340 },
    { path: "~/.openagents/AGENTS.md", scope: "user", tokens: 680 }
  ],
  skills: [
    { name: "psionic-bench", tokens: 920 },
    { name: "effect-v4-migration", tokens: 760 },
    { name: "darklit-tui-theme", tokens: 510 }
  ],
  messages: 34_600,
  reasoningTokens: 6_480,
  attachments: [
    { label: "apps/storybook/src/tui/worker.ts", kind: "file", tokens: 1_950 },
    { label: "tui-context-grid-mockup.png", kind: "image", tokens: 1_280 }
  ]
}

const buildMockStatsReport = (): LocalStatsReport => {
  const dailyBuckets: Array<DailyStatsBucket> = []
  const baseMs = Date.UTC(2026, 9, 1) // 84 days up to 2026-12-23
  for (let i = 0; i < 84; i += 1) {
    const d = new Date(baseMs + i * 86_400_000)
    const dateKey = d.toISOString().slice(0, 10)
    const wave = (i * 7 + 3) % 11
    const active = wave !== 0
    const sessions = active ? 1 + (wave % 4) : 0
    const turns = active ? sessions * (6 + (wave % 9)) : 0
    const toolCalls = active ? turns * 3 : 0
    const tokens = active ? turns * 9_400 + wave * 14_500 : 0
    dailyBuckets.push({ dateKey, sessions, turns, toolCalls, tokens })
  }

  return {
    generatedAt: "2026-12-23T18:30:00.000Z",
    referenceDateKey: "2026-12-23",
    totalSessions: 186,
    totalTurns: 2_418,
    totalToolCalls: 7_312,
    totalInputTokens: 24_860_000,
    totalOutputTokens: 4_920_000,
    totalCachedInputTokens: 18_410_000,
    totalTokens: 29_780_000,
    cacheHitRate: 0.741,
    totalDurationMs: 41_200_000,
    avgTokensPerSecond: 124.6,
    currentStreakDays: 14,
    longestStreakDays: 29,
    activeDays: 76,
    dailyBuckets,
    models: [
      {
        model: "Qwen4-35B-A3B · PQ4A 1217",
        provider: "psionic-local",
        sessions: 118,
        turns: 1_640,
        toolCalls: 5_120,
        inputTokens: 17_200_000,
        outputTokens: 3_410_000,
        cachedInputTokens: 13_100_000,
        totalTokens: 20_610_000,
        cacheHitRate: 0.762,
        avgTokensPerSecond: 118.4,
        lastUsedAt: "2026-12-23T18:28:00.000Z"
      },
      {
        model: "Muse Glimmer 1.5 Local",
        provider: "psionic-local",
        sessions: 49,
        turns: 582,
        toolCalls: 1_690,
        inputTokens: 5_840_000,
        outputTokens: 1_160_000,
        cachedInputTokens: 4_120_000,
        totalTokens: 7_000_000,
        cacheHitRate: 0.705,
        avgTokensPerSecond: 162.8,
        lastUsedAt: "2026-12-23T16:10:00.000Z"
      },
      {
        model: "Mistral 5 Nano MXFP4",
        provider: "psionic-local",
        sessions: 19,
        turns: 196,
        toolCalls: 502,
        inputTokens: 1_820_000,
        outputTokens: 350_000,
        cachedInputTokens: 1_190_000,
        totalTokens: 2_170_000,
        cacheHitRate: 0.654,
        avgTokensPerSecond: 214.2,
        lastUsedAt: "2026-12-22T21:05:00.000Z"
      }
    ],
    workspaces: [
      {
        cwd: "/workspace/openagents/apps/psionic-code",
        label: "apps/psionic-code",
        sessions: 112,
        turns: 1_510,
        toolCalls: 4_680,
        totalTokens: 18_940_000,
        lastActiveAt: "2026-12-23T18:28:00.000Z"
      },
      {
        cwd: "/workspace/openagents/apps/storybook",
        label: "apps/storybook",
        sessions: 51,
        turns: 640,
        toolCalls: 1_920,
        totalTokens: 7_810_000,
        lastActiveAt: "2026-12-23T17:45:00.000Z"
      },
      {
        cwd: "/workspace/openagents/packages/ui",
        label: "packages/ui",
        sessions: 23,
        turns: 268,
        toolCalls: 712,
        totalTokens: 3_030_000,
        lastActiveAt: "2026-12-22T14:20:00.000Z"
      }
    ]
  }
}

const MOCK_DOCTOR_REPORT: DoctorReport = {
  ok: false,
  version: "0.4.2",
  cwd: "/workspace/openagents/apps/psionic-code",
  generatedAt: "2026-12-23T18:30:00.000Z",
  durationMs: 142,
  counts: { pass: 5, warn: 2, fail: 1, total: 8 },
  checks: [
    {
      id: "psionic-metal-server",
      title: "Psionic Metal Inference Server (:8093)",
      category: "runtime",
      status: "pass",
      summary: "Qwen4-35B-A3B · PQ4A 1217 healthy (21.4 GiB Metal resident, 131k ctx)",
      durationMs: 28
    },
    {
      id: "decision-8b-daemon",
      title: "Psionic Decision-8B Safety Classifier (:8094)",
      category: "runtime",
      status: "pass",
      summary: "Loopback classifier active (p50 latency 19 ms)",
      durationMs: 14
    },
    {
      id: "mcp-linear-oauth",
      title: "MCP Server Health — linear",
      category: "extensibility",
      status: "fail",
      summary: "OAuth 2.1 access token expired 42m ago on https://mcp.linear.app/mcp",
      detail: "Token refresh returned HTTP 401 invalid_grant for client binding linear-pkce.",
      fix: "Open `/mcp`, select `linear`, and press `o` to complete PKCE loopback re-authentication.",
      durationMs: 41
    },
    {
      id: "instruction-budget",
      title: "Workspace Instruction File Budget",
      category: "workspace",
      status: "warn",
      summary: "docs/legacy/AGENTS.md is 46.8 KB (~11.7k tokens), exceeding 40 KB advisory",
      detail: "Large nested instruction files reduce free context window before autocompact.",
      fix: "Split reference tables into on-demand skills under `.openagents/skills/`.",
      durationMs: 11
    },
    {
      id: "pq4a-lora-update",
      title: "Local Model Checkpoint Currency",
      category: "runtime",
      status: "warn",
      summary: "Surgical LoRA update available (PQ4A 1214 -> PQ4A 1217 · 430 MiB delta)",
      fix: "Run `/upgrade-model` or press `g` inside `/models` to upgrade in the background.",
      durationMs: 18
    },
    {
      id: "ripgrep-binary",
      title: "ripgrep (rg) Availability",
      category: "tools",
      status: "pass",
      summary: "ripgrep 14.1.1 (+SIMD +PCRE2) at /opt/homebrew/bin/rg",
      durationMs: 9
    },
    {
      id: "git-worktree",
      title: "Git Repository & Worktree State",
      category: "workspace",
      status: "pass",
      summary: "Clean index on branch feat/tui-storybook-modals (git 2.48.1)",
      durationMs: 13
    },
    {
      id: "settings-cascade",
      title: "Settings Cascade & Managed Policy Schema",
      category: "config",
      status: "pass",
      summary: "4 layers validated (schemaVersion 2 · 0 conflicts)",
      durationMs: 8
    }
  ]
}

const MOCK_TASKS_NOW_MS = 1_766_514_600_000

const MOCK_TASK_ENTRIES: ReadonlyArray<TasksModalEntry> = [
  {
    id: "tsk_bench_pq4a",
    kind: "local_bash",
    status: "running",
    label: "bun scripts/bench-metal-decode.ts --model local/pq4a",
    detail: "Sampling 256-token decode throughput across 8 batch depths",
    pid: 48_291,
    startedAt: MOCK_TASKS_NOW_MS - 38_000,
    outputLines: [
      "[00:01] Probing 127.0.0.1:8093/props -> Qwen4-35B-A3B PQ4A 1217",
      "[00:08] Warmup 4,096-token prefix cache complete (1,842 tok/s prefill)",
      "[00:19] Depth 16k: 121.4 tok/s decode · Metal working set 21.4 GiB",
      "[00:31] Depth 32k: 117.9 tok/s decode · DFlash2 draft accept 78.3%",
      "[00:37] Running depth 64k sample..."
    ]
  },
  {
    id: "sub_kernel_audit",
    kind: "subagent",
    status: "running",
    label: "psionic-kernel-reviewer · Audit row-block quantization bounds",
    detail: "Inspecting crates/psionic-metal/src/quant/pq4a.metal",
    startedAt: MOCK_TASKS_NOW_MS - 64_000,
    model: "Qwen4-35B-A3B · PQ4A",
    tokensUsed: 18_420,
    outputLines: [
      "Read crates/psionic-metal/src/quant/pq4a.metal (lines 1-240)",
      "Verified super-block scale alignment (32-byte boundary) on M4 Max.",
      "Checking tail-tile bounds guard when K % 128 != 0..."
    ]
  },
  {
    id: "cron_health_sweep",
    kind: "cron",
    status: "running",
    label: "*/15 * * * * · Verify loopback sidecar ports (:8093, :8094)",
    detail: "Next trigger in 9m 12s · 14 consecutive passes",
    startedAt: MOCK_TASKS_NOW_MS - 1_240_000,
    outputLines: [
      "[18:00:00] :8093 HTTP 200 OK (11 ms) · :8094 HTTP 200 OK (6 ms)",
      "[18:15:00] :8093 HTTP 200 OK (9 ms)  · :8094 HTTP 200 OK (5 ms)"
    ]
  },
  {
    id: "tsk_storybook_check",
    kind: "local_bash",
    status: "completed",
    label: "pnpm --dir apps/storybook check",
    detail: "tsc --noEmit -p tsconfig.json",
    pid: 47_910,
    startedAt: MOCK_TASKS_NOW_MS - 195_000,
    finishedAt: MOCK_TASKS_NOW_MS - 181_000,
    exitCode: 0,
    outputLines: [
      "> @openagentsinc/storybook@0.1.0 check",
      "> tsc --noEmit -p tsconfig.json",
      "Done in 13.8s (0 errors)."
    ]
  }
]

const MOCK_TEAM_MEMBERS: ReadonlyArray<TeamMemberView> = [
  {
    id: "agent-lead",
    name: "coordinator",
    role: "Lead Architect",
    kind: "leader",
    status: "running",
    model: "Qwen4-35B-A3B · PQ4A 1217",
    turnCount: 14,
    toolCount: 38,
    tokenCount: 64_200,
    unreadMessages: 1,
    worktreePath: "/workspace/openagents",
    summary: "Coordinating 3-slice OpenTUI Storybook integration & typecheck gate"
  },
  {
    id: "agent-slice-1",
    name: "shell-worker",
    role: "Transcript & Chrome Author",
    kind: "teammate",
    status: "completed",
    model: "Muse Glimmer 1.5 Local",
    turnCount: 9,
    toolCount: 27,
    tokenCount: 41_800,
    unreadMessages: 0,
    worktreePath: "/workspace/openagents/.psionic/worktrees/slice-1",
    summary: "Completed shell, status line, welcome card, and diff viewer stories"
  },
  {
    id: "agent-slice-2",
    name: "pickers-worker",
    role: "Pickers & Search Author",
    kind: "teammate",
    status: "running",
    model: "Muse Glimmer 1.5 Local",
    turnCount: 7,
    toolCount: 21,
    tokenCount: 33_500,
    unreadMessages: 0,
    worktreePath: "/workspace/openagents/.psionic/worktrees/slice-2",
    summary: "Wiring interactive fuzzy search, rewind, and resume picker scenes"
  },
  {
    id: "agent-slice-3",
    name: "modals-verifier",
    role: "Safety & Diagnostics Verifier",
    kind: "subagent",
    status: "running",
    model: "Mistral 5 Nano MXFP4",
    turnCount: 5,
    toolCount: 14,
    tokenCount: 19_400,
    unreadMessages: 2,
    summary: "Verifying keyboard navigation across 25 management and safety modals"
  }
]

const MOCK_TEAM_TASKS: ReadonlyArray<TeamTaskView> = [
  {
    id: "T-101",
    title: "Mount shell, transcript, and tool approval OpenTUI scenes",
    status: "completed",
    owner: "shell-worker",
    detail: "Verified 8 themes and live key dispatch"
  },
  {
    id: "T-102",
    title: "Mount interactive pickers, rewind, and global search modals",
    status: "in_progress",
    owner: "pickers-worker",
    detail: "Testing Ctrl+R history search and fuzzy file picker"
  },
  {
    id: "T-103",
    title: "Mount 25 workspace management, diagnostics, and safety guard modals",
    status: "in_progress",
    owner: "modals-verifier",
    detail: "Validating ArrowUp/ArrowDown/Tab/Space across all 4 scenes"
  },
  {
    id: "T-104",
    title: "Capture static fallback snapshots & publish Storybook build",
    status: "blocked",
    owner: "coordinator",
    blockedBy: ["T-102", "T-103"],
    detail: "Waiting for slices 2 and 3 to pass tsc --noEmit"
  }
]

const MOCK_TEAM_MAILBOX: ReadonlyArray<TeamMailboxItem> = [
  {
    id: "msg-1",
    from: "shell-worker",
    to: "coordinator",
    kind: "status",
    text: "Slice 1 scenes verified clean in Bun headless renderer; 0 tsc errors.",
    timestamp: "18:24:12",
    unread: true
  },
  {
    id: "msg-2",
    from: "coordinator",
    to: "modals-verifier",
    kind: "assignment",
    text: "Ensure browser CSF3 stories never import @opentui/core directly.",
    timestamp: "18:21:05",
    unread: false
  },
  {
    id: "msg-3",
    from: "pickers-worker",
    to: "coordinator",
    kind: "progress",
    text: "Rewind diff preview and session resume picker frames rendering cleanly.",
    timestamp: "18:19:44",
    unread: false
  }
]

const MOCK_MEMORY_HIERARCHY: ReadonlyArray<MemoryFileItem> = [
  {
    id: "mem-managed",
    label: "Managed Enterprise Policy",
    filePath: "/Library/Application Support/OpenAgents/psionic-code/AGENTS.md",
    category: "managed",
    exists: true,
    bytes: 1_840,
    estimatedTokens: 460,
    largeAdvisory: false,
    preview:
      "# Managed Policy\n- Enforce local loopback inference (`127.0.0.1`).\n- Require explicit approval before modifying production deploy manifests."
  },
  {
    id: "mem-user",
    label: "User Global Instructions",
    filePath: "~/.openagents/AGENTS.md",
    category: "user",
    exists: true,
    bytes: 2_720,
    estimatedTokens: 680,
    largeAdvisory: false,
    preview:
      "# User Preferences\n- Use Bun + pnpm workspaces.\n- Keep Darklit v2 pure #000000 ground with zero heavy shadows."
  },
  {
    id: "mem-project",
    label: "Project Root AGENTS.md",
    filePath: "/workspace/openagents/AGENTS.md",
    category: "project",
    exists: true,
    bytes: 9_360,
    estimatedTokens: 2_340,
    largeAdvisory: false,
    preview:
      "# OpenAgents Monorepo\n- Effect v4 (`effect/ui`) components in `packages/ui`.\n- Real OpenTUI terminal renderers in `apps/psionic-code/src/tui`."
  },
  {
    id: "mem-nested",
    label: "Nested Legacy Reference",
    filePath: "/workspace/openagents/docs/legacy/AGENTS.md",
    category: "nested",
    exists: true,
    bytes: 46_800,
    estimatedTokens: 11_700,
    largeAdvisory: true,
    preview:
      "# Legacy Migration Notes (Advisory: >40 KB)\nConsider moving verbose tables into `.openagents/skills/` to save context budget."
  }
]

const MOCK_AUTO_MEMORY: ReadonlyArray<MemoryFileItem> = [
  {
    id: "auto-tui",
    label: "tui-worker-architecture.md",
    filePath: "~/.openagents/psionic-code/memory/openagents/tui-worker-architecture.md",
    category: "auto",
    exists: true,
    bytes: 1_920,
    estimatedTokens: 480,
    largeAdvisory: false,
    preview:
      "# TUI Worker RPC\n`worker.ts` runs under Bun with `@opentui/core/testing` and streams `TuiCapturedFrame` spans over JSON-RPC."
  },
  {
    id: "auto-bench",
    label: "metal-pq4a-baselines.md",
    filePath: "~/.openagents/psionic-code/memory/openagents/metal-pq4a-baselines.md",
    category: "auto",
    exists: true,
    bytes: 1_280,
    estimatedTokens: 320,
    largeAdvisory: false,
    preview:
      "# PQ4A Baselines\nPQ4A 1217 achieves 118 tok/s decode on M4 Max with 78% DFlash2 draft acceptance."
  }
]

// ---------------------------------------------------------------------------
// Scene 3 Fixtures — Interactive Q&A, Help & Setup Modals
// ---------------------------------------------------------------------------

const MOCK_QUESTION_REQUEST: AskUserQuestionRequest = {
  questions: [
    {
      header: "Quantization",
      question: "Which local Psionic model profile should back interactive code review?",
      options: [
        {
          label: "Qwen4-35B-A3B · PQ4A 1217 (Recommended)",
          description: "Highest multi-file reasoning accuracy · 21.4 GiB Metal · 118 tok/s",
          markdown: [
            "### Qwen4-35B-A3B · PQ4A 1217",
            "",
            "- **Architecture**: 35B MoE (3B active) + surgical LoRA `v35_L11_24`",
            "- **Speculative Drafter**: `DFlash2` (78% draft token acceptance)",
            "- **Context Window**: `131,072` tokens on `127.0.0.1:8093`"
          ].join("\n")
        },
        {
          label: "Muse Glimmer 1.5 Local · Q4_K_M",
          description: "Fast 14B dense coder · 9.8 GiB Metal · 164 tok/s",
          markdown: [
            "### Muse Glimmer 1.5 Local",
            "",
            "- **Architecture**: 14B dense coder (`Q4_K_M`)",
            "- **Footprint**: `9.8 GiB` unified memory on `127.0.0.1:8095`",
            "- **Ideal For**: Rapid single-file edits and commit summaries"
          ].join("\n")
        },
        {
          label: "Mistral 5 Nano · MXFP4",
          description: "Ultra-compact 8B profile for 16 GB laptops · 5.8 GiB Metal",
          markdown: [
            "### Mistral 5 Nano · MXFP4",
            "",
            "- **Architecture**: 8B hardware-native `MXFP4`",
            "- **Footprint**: `5.8 GiB` unified memory · `214 tok/s`"
          ].join("\n")
        }
      ]
    },
    {
      header: "Verification",
      question: "Which verification gates should run automatically on PostToolUse?",
      multiSelect: true,
      options: [
        {
          label: "TypeScript project check (tsc --noEmit)",
          description: "Fast incremental type verification (<15s)"
        },
        {
          label: "Headless OpenTUI frame smoke test",
          description: "Captures char frames and tests keyboard navigation"
        },
        {
          label: "Metal kernel bounds sanitizer",
          description: "Runs shader buffer bounds checks when .metal files change"
        }
      ]
    }
  ]
}

const MOCK_ELICITATION_REQUEST: McpElicitationRequest = {
  serverName: "openagents",
  mode: "form",
  elicitationId: "elic_release_gate_01",
  message:
    "Configure local benchmark & release artifact parameters before publishing the PQ4A 1217 verification report:",
  requestedSchema: {
    type: "object",
    properties: {
      releaseChannel: {
        type: "string",
        title: "Release Channel",
        description: "Target distribution track for signed model manifest",
        enum: ["nightly", "canary", "stable"],
        default: "canary"
      },
      contextLengthTokens: {
        type: "integer",
        title: "Context Window (tokens)",
        description: "Maximum KV-cache context length to validate",
        minimum: 8192,
        maximum: 131072,
        default: 65536
      },
      includeMetalTrace: {
        type: "boolean",
        title: "Attach Metal GPU Counters",
        description: "Include occupancy & bandwidth summary (no user prompts)",
        default: true
      },
      reviewerNote: {
        type: "string",
        title: "Verification Note",
        description: "Short summary attached to the benchmark artifact",
        default: "Verified on M4 Max 128 GB across all 8 Darklit theme presets"
      }
    },
    required: ["releaseChannel", "contextLengthTokens"]
  }
}

const MOCK_PERMISSION_RULES: ReadonlyArray<PermissionRule> = [
  {
    toolName: "read",
    behavior: "allow",
    source: "projectSettings"
  },
  {
    toolName: "grep",
    behavior: "allow",
    source: "projectSettings"
  },
  {
    toolName: "bash",
    pattern: "pnpm --dir apps/storybook check*",
    behavior: "allow",
    source: "localSettings"
  },
  {
    toolName: "bash",
    pattern: "git push*",
    behavior: "ask",
    source: "userSettings"
  },
  {
    toolName: "edit",
    pattern: ".mcp.json",
    behavior: "ask",
    source: "projectSettings"
  },
  {
    toolName: "bash",
    pattern: "git reset --hard*",
    behavior: "deny",
    source: "policy"
  },
  {
    toolName: "bash",
    pattern: "rm -rf /*",
    behavior: "deny",
    source: "policy"
  }
]

// ---------------------------------------------------------------------------
// Scene 4 Fixtures — Safety, Policy & Workspace Trust Dialogs
// ---------------------------------------------------------------------------

const MOCK_UNTRUSTED_ARTIFACTS: WorkspaceUntrustedArtifacts = {
  hasRepoMcpConfig: true,
  hasRepoSettings: true,
  hasRepoHooks: true,
  detectedPaths: [
    "/workspace/untrusted-partner-repo/.mcp.json",
    "/workspace/untrusted-partner-repo/.psionic/settings.json",
    "/workspace/untrusted-partner-repo/.psionic/hooks.json",
    "/workspace/untrusted-partner-repo/.openagents/skills/deploy-preview/SKILL.md"
  ]
}

const MOCK_SETTINGS_WARNINGS: ReadonlyArray<SettingsWarning> = [
  {
    code: "malformed_json",
    layer: "local",
    filePath: "/workspace/openagents/.psionic/settings.local.json",
    message: "Unexpected trailing token '}' at line 18, column 3 while parsing JSONC layer"
  },
  {
    code: "security_override_rejected",
    layer: "project",
    filePath: "/workspace/openagents/.psionic/settings.json",
    field: "allowAllEnvVars",
    message: "Project settings cannot enable 'allowAllEnvVars' (restricted to user or managed policy)"
  }
]

const MOCK_MCP_CANDIDATES: ReadonlyArray<MCPServerCandidate> = [
  {
    name: "openagents-gateway",
    transport: "http",
    target: "https://openagents.com/mcp/gateway",
    sourcePath: ".mcp.json",
    preselected: true
  },
  {
    name: "repo-sqlite-inspector",
    transport: "stdio",
    target: "bun scripts/mcp-sqlite-readonly.ts --db ./fixtures/eval.db",
    sourcePath: ".mcp.json",
    preselected: true
  },
  {
    name: "playwright-preview",
    transport: "stdio",
    target: "npx @playwright/mcp --headless",
    sourcePath: ".mcp.json",
    preselected: false
  },
  {
    name: "custom-webhook-bridge",
    transport: "sse",
    target: "http://127.0.0.1:9440/sse",
    sourcePath: ".mcp.json",
    preselected: false
  }
]

// ---------------------------------------------------------------------------
// Scene Definitions
// ---------------------------------------------------------------------------

const workspaceModalsScene: TuiSceneDefinition<WorkspaceModalsSceneArgs> = {
  id: "tui-workspace-modals",
  title: "Workspace Management Modals",
  interactive: true,
  trimBlankBottom: true,
  defaultArgs: {
    theme: "darklit",
    cols: 108,
    rows: 34,
    modal: "agents"
  },
  resolveSize: (args) => ({
    cols: coerceCols(args.cols, 108),
    rows: coerceRows(args.rows, 34)
  }),
  mount: (ctx): TuiMountedScene => {
    const theme = resolveTokens(ctx.theme, ctx.themeName)
    const host = createModalHost(ctx.renderer, theme)
    const modal: WorkspaceModalId = ctx.args.modal ?? "agents"

    switch (modal) {
      case "agents": {
        const controller = new AgentsModalController({
          customProfiles: MOCK_CUSTOM_AGENTS,
          cwd: "/workspace/openagents",
          homeDir: "/tmp/psionic-storybook-home",
          maxVisibleRows: 9
        })
        const redraw = (): void => {
          renderAgentsModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "skills": {
        let controllerRef: SkillsModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderSkillsModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new SkillsModalController({
          skills: MOCK_SKILLS,
          maxVisibleRows: 8,
          previewViewportLines: 9,
          onToggleSkill: (_skill, enabled, scope) => ({
            ok: true,
            notice: `Updated skill state (${enabled ? "enabled" : "disabled"} in ${scope} scope)`
          }),
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "hooks": {
        const controller = new HooksModalController({
          hooks: MOCK_HOOKS,
          cwd: "/workspace/openagents",
          sessionId: "sess_storybook_hooks",
          maxVisibleRows: 9
        })
        const redraw = (): void => {
          renderHooksModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "mcp": {
        let controllerRef: McpManagerModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderMcpManagerModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new McpManagerModalController({
          manager: createMockMcpManager(),
          cwd: "/workspace/openagents",
          homeDir: "/tmp/psionic-storybook-home",
          maxVisibleRows: 8,
          onToggleEnabled: () => {},
          onOAuthLogin: async () => {},
          onOAuthLogout: () => {},
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "models_manager": {
        const controller = new ModelsManagerModalController({
          catalog: MOCK_MODELS_CATALOG,
          statusMessage:
            "PQ4A 1217 surgical LoRA checkpoint available (430 MiB) · press 'g' to upgrade in background",
          statusTone: "info",
          onCommand: (cmd, ctrl) => {
            ctrl.setStatus(`Triggered '${cmd.type}' for ${cmd.modelId}`, "info")
          }
        })
        const redraw = (): void => {
          renderModelsManagerModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "model_upgrade": {
        const controller = new ModelUpgradeModalController({
          state: {
            phase: "upgrade-available",
            installedReleaseLabel: "PQ4A 1214",
            installedCheckpointTag: "v35_L11_21",
            installedSha256Prefix: "9f4c21a8",
            installedSupportNote: "Currently serving active session on 127.0.0.1:8093",
            latestReleaseId: "pq4a-1217-v35_L11_24",
            latestReleaseLabel: "PQ4A 1217",
            latestCheckpointTag: "v35_L11_24",
            latestSha256Prefix: "4e81d03b",
            downloadSizeLabel: "430 MiB LoRA delta",
            baseModelSummary: "Qwen4-35B-A3B PQ4A base shards unchanged (19.2 GiB reused on disk)",
            companionSummary: "DFlash2 speculative drafter v2 compatible (zero re-download)",
            benchmarks: DEFAULT_PQ4A_1217_BENCHMARKS
          }
        })
        const redraw = (): void => {
          renderModelUpgradeModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }
    }
  }
}

const diagnosticsAndTeamModalsScene: TuiSceneDefinition<DiagnosticsModalsSceneArgs> = {
  id: "tui-diagnostics-and-team-modals",
  title: "Diagnostics, Context & Team Modals",
  interactive: true,
  trimBlankBottom: true,
  defaultArgs: {
    theme: "darklit",
    cols: 108,
    rows: 36,
    modal: "context"
  },
  resolveSize: (args) => ({
    cols: coerceCols(args.cols, 108),
    rows: coerceRows(args.rows, 36)
  }),
  mount: (ctx): TuiMountedScene => {
    const theme = resolveTokens(ctx.theme, ctx.themeName)
    const host = createModalHost(ctx.renderer, theme)
    const modal: DiagnosticsModalId = ctx.args.modal ?? "context"

    switch (modal) {
      case "context": {
        let controllerRef: ContextModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderContextModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new ContextModalController({
          input: MOCK_CONTEXT_INPUT,
          cols: ctx.cols,
          rows: ctx.rows,
          maxVisibleItems: 6,
          onRefresh: () => MOCK_CONTEXT_INPUT,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "stats": {
        const report = buildMockStatsReport()
        let rerenderFn: (() => void) | undefined
        const controller = new StatsModalController({
          report,
          cols: ctx.cols,
          rows: ctx.rows,
          maxVisibleRows: 8,
          onRefresh: () => report,
          onChange: () => {
            rerenderFn?.()
            ctx.renderer.requestRender()
          }
        })
        const mounted = mountStatsModal(ctx.renderer, controller, theme)
        rerenderFn = mounted.rerender
        host.add(mounted.root)
        mounted.rerender()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            mounted.rerender()
            ctx.renderer.requestRender()
          }
        }
      }

      case "doctor": {
        let controllerRef: DoctorModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderDoctorModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new DoctorModalController({
          initialReport: MOCK_DOCTOR_REPORT,
          maxVisibleChecks: 8,
          expandFailedByDefault: true,
          runChecks: async () => MOCK_DOCTOR_REPORT,
          copyText: () => true,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "tasks": {
        let controllerRef: TasksModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderTasksModal(ctx.renderer, host, theme, {
            controller: controllerRef,
            viewportWidth: ctx.cols,
            viewportHeight: ctx.rows
          })
          ctx.renderer.requestRender()
        }
        const controller = new TasksModalController({
          entries: MOCK_TASK_ENTRIES,
          nowMs: MOCK_TASKS_NOW_MS,
          maxVisibleListRows: 6,
          tailViewportLines: 7,
          onKillTask: () => true,
          onRefreshEntries: () => MOCK_TASK_ENTRIES,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "team": {
        const controller = new TeamModalController({
          teamName: "tui-storybook-wave",
          members: MOCK_TEAM_MEMBERS,
          tasks: MOCK_TEAM_TASKS,
          mailbox: MOCK_TEAM_MAILBOX,
          maxVisibleRows: 8
        })
        const redraw = (): void => {
          renderTeamModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "memory": {
        const controller = new MemoryModalController({
          hierarchyEntries: MOCK_MEMORY_HIERARCHY,
          autoMemoryEntries: MOCK_AUTO_MEMORY,
          autoMemoryEnabled: true,
          autoMemoryDir: "~/.openagents/psionic-code/memory/openagents",
          maxVisibleRows: 7
        })
        const redraw = (): void => {
          renderMemoryModal(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "todos": {
        const todoStore = new TodoStore()
        todoStore.replaceAll([
          {
            id: makeTaskId("todo-1"),
            content: "Wire WorkspaceModals scene (agents, skills, hooks, mcp, models)",
            status: "completed",
            priority: "high"
          },
          {
            id: makeTaskId("todo-2"),
            content: "Wire Context 10x10 token grid, Stats heatmap, and Doctor health checks",
            status: "completed",
            priority: "high"
          },
          {
            id: makeTaskId("todo-3"),
            content: "Verify live ArrowUp/ArrowDown/Tab key navigation in Bun worker",
            status: "in_progress",
            priority: "high"
          },
          {
            id: makeTaskId("todo-4"),
            content: "Run tsc --noEmit across CSF3 terminal modal story files",
            status: "pending",
            priority: "medium"
          },
          {
            id: makeTaskId("todo-5"),
            content: "Confirm zero vendor strings in mock fixtures and descriptions",
            status: "pending",
            priority: "low"
          }
        ])

        const overlayController = new TodoOverlayController({
          renderer: ctx.renderer,
          host,
          initialScreenMode: "alternate-screen",
          initialDisplayMode: "auto",
          getTheme: () => theme,
          isOccluded: () => true,
          getReducedMotion: () => true
        })
        overlayController.bindStore(todoStore)

        const modalContainer = new BoxRenderable(ctx.renderer, {
          width: "100%",
          flexDirection: "column"
        })
        host.add(modalContainer)

        const { descriptor } = createTodosModalDescriptor({
          getTodoStore: () => todoStore,
          getOverlayMode: () => overlayController.getDisplayMode(),
          onCycleOverlayMode: () => overlayController.toggleDisplayMode(),
          onClearTodos: () => todoStore.clear()
        })

        const redraw = (): void => {
          renderTodosModal(ctx.renderer, modalContainer, theme, descriptor.getState())
          ctx.renderer.requestRender()
        }
        redraw()

        return {
          dispose: () => {
            overlayController.dispose()
          },
          onKey: (input: TuiSceneKeyInput) => {
            descriptor.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }
    }
  }
}

const interactiveAndHelpModalsScene: TuiSceneDefinition<InteractiveModalsSceneArgs> = {
  id: "tui-interactive-and-help-modals",
  title: "Interactive Q&A, Help & Setup Modals",
  interactive: true,
  trimBlankBottom: true,
  defaultArgs: {
    theme: "darklit",
    cols: 108,
    rows: 34,
    modal: "question"
  },
  resolveSize: (args) => ({
    cols: coerceCols(args.cols, 108),
    rows: coerceRows(args.rows, 34)
  }),
  mount: async (ctx): Promise<TuiMountedScene> => {
    const theme = resolveTokens(ctx.theme, ctx.themeName)
    const host = createModalHost(ctx.renderer, theme)
    const modal: InteractiveModalId = ctx.args.modal ?? "question"

    switch (modal) {
      case "question": {
        let controllerRef: QuestionModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderQuestionModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new QuestionModalController({
          request: MOCK_QUESTION_REQUEST,
          previewViewportLines: 10,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "elicitation": {
        let controllerRef: ElicitationModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderElicitationModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new ElicitationModalController({
          request: MOCK_ELICITATION_REQUEST,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "btw": {
        let controllerRef: BtwModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderBtwModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        let clockMs = 1_766_514_600_000
        const controller = new BtwModalController({
          initialQuestion:
            "How does TuiSceneStage keep interactive keyboard latency low while rendering real OpenTUI buffers?",
          viewportLines: 12,
          now: () => {
            clockMs += 420
            return clockMs
          },
          copyText: () => true,
          runQuery: async (_question, callbacks) => {
            callbacks.onReasoningDelta?.(
              "Checking worker.ts session cache and frameCodec RLE span compaction."
            )
            callbacks.onDelta(
              [
                "`worker.ts` keeps up to 24 warm `TestRendererSetup` sessions keyed by `sessionId`.",
                "",
                "- Browser `KeyInput` dispatches to `/__oa_tui/rpc` (`op: \"key\"`).",
                "- `browserKeyToModalKey` maps DOM keys onto `ModalKeyInput`.",
                "- `encodeCapturedFrame` run-length encodes adjacent styled cells into compact `TuiCapturedFrame` spans."
              ].join("\n")
            )
          },
          onChange: redraw
        })
        controllerRef = controller
        await controller.getActivePromise()
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "help": {
        let controllerRef: HelpModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderHelpModal(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new HelpModalController({
          maxVisibleRows: 11,
          keybindingsPath: "~/.openagents/psionic-code/keybindings.json",
          customEntries: [
            {
              name: "psionic-bench",
              kind: "skill",
              description: "Run Metal decode tok/s benchmarks on :8093 / :8095",
              scope: "workspace",
              argumentHint: "[--model local/pq4a]",
              filePath: ".openagents/skills/psionic-bench/SKILL.md"
            },
            {
              name: "review-worktree",
              kind: "command",
              description: "Inspect uncommitted diff hunks with security & schema checklist",
              scope: "workspace",
              argumentHint: "[base-branch]",
              filePath: ".openagents/commands/review-worktree.md"
            },
            {
              name: "mcp-gateway-audit",
              kind: "skill",
              description: "Verify pure ${ENV_VAR} MCP credential references",
              scope: "global",
              filePath: "~/.openagents/skills/mcp-gateway-audit/SKILL.md"
            }
          ],
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "shortcuts": {
        let controllerRef: ShortcutOverlayController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderShortcutOverlay(ctx.renderer, host, theme, controllerRef.getState())
          ctx.renderer.requestRender()
        }
        const controller = new ShortcutOverlayController({
          cols: ctx.cols,
          maxVisibleRows: 14,
          keybindingsPath: "~/.openagents/psionic-code/keybindings.json",
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "permissions": {
        let controllerRef: PermissionsModalController | undefined
        const redraw = (): void => {
          if (!controllerRef) return
          renderPermissionsModal(ctx.renderer, host, theme, {
            controller: controllerRef,
            viewportWidth: ctx.cols,
            viewportHeight: ctx.rows
          })
          ctx.renderer.requestRender()
        }
        const controller = new PermissionsModalController({
          cwd: "/workspace/openagents/apps/psionic-code",
          homeDir: "/tmp/psionic-storybook-home",
          currentMode: "auto",
          rules: MOCK_PERMISSION_RULES,
          additionalDirectories: [
            { path: "/workspace/openagents/packages/ui", scope: "projectSettings" },
            { path: "/workspace/openagents/apps/storybook", scope: "session" }
          ],
          persistToDisk: false,
          maxVisibleRows: 8,
          onChange: redraw
        })
        controllerRef = controller
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "terminal_setup": {
        let rerenderFn: (() => void) | undefined
        const controller = new TerminalSetupModalController({
          env: {
            TERM_PROGRAM: "ghostty",
            TERM_PROGRAM_VERSION: "1.1.2",
            TERM: "xterm-ghostty",
            COLORTERM: "truecolor"
          },
          homeDir: "/tmp/psionic-storybook-terminal-home",
          platform: "darwin",
          initialTerminalId: "ghostty",
          copyText: () => true,
          onChange: () => {
            rerenderFn?.()
            ctx.renderer.requestRender()
          }
        })
        const mounted = mountTerminalSetupModal(ctx.renderer, controller, theme)
        rerenderFn = mounted.rerender
        host.add(mounted.root)
        mounted.rerender()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            mounted.rerender()
            ctx.renderer.requestRender()
          }
        }
      }
    }
  }
}

const safetyAndTrustDialogsScene: TuiSceneDefinition<SafetyDialogsSceneArgs> = {
  id: "tui-safety-and-trust-dialogs",
  title: "Safety, Policy & Workspace Trust Guards",
  interactive: true,
  trimBlankBottom: true,
  defaultArgs: {
    theme: "darklit",
    cols: 96,
    rows: 28,
    dialog: "trust"
  },
  resolveSize: (args) => ({
    cols: coerceCols(args.cols, 96),
    rows: coerceRows(args.rows, 28)
  }),
  mount: (ctx): TuiMountedScene => {
    const theme = resolveTokens(ctx.theme, ctx.themeName)
    const host = createModalHost(ctx.renderer, theme)
    const dialog: SafetyDialogId = ctx.args.dialog ?? "trust"

    switch (dialog) {
      case "trust": {
        const controller = new TrustDialogController({
          cwd: "/workspace/untrusted-partner-repo",
          canonicalPath: "/workspace/untrusted-partner-repo",
          artifacts: MOCK_UNTRUSTED_ARTIFACTS,
          allowSafeMode: true,
          maxVisibleRiskItems: 6
        })
        const redraw = (): void => {
          renderTrustDialog(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "bypass_permissions": {
        const controller = new BypassPermissionsDialogController({
          currentMode: "auto",
          cwd: "/workspace/openagents/apps/psionic-code"
        })
        const redraw = (): void => {
          renderBypassPermissionsDialog(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "invalid_settings": {
        const controller = new InvalidSettingsDialogController({
          warnings: MOCK_SETTINGS_WARNINGS,
          maxVisibleErrors: 5
        })
        const redraw = (): void => {
          renderInvalidSettingsDialog(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "mcp_multiselect": {
        const controller = new MCPServerMultiselectDialogController({
          configPath: "/workspace/openagents/.mcp.json",
          servers: MOCK_MCP_CANDIDATES,
          maxVisibleRows: 6
        })
        const redraw = (): void => {
          renderMCPServerMultiselectDialog(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }

      case "worktree_exit": {
        const controller = new WorktreeExitDialogController({
          worktreePath: "/workspace/openagents/.psionic/worktrees/feat-tui-modals",
          branchLabel: "worktree/feat-tui-modals",
          diffSummary: "4 modified, 1 untracked (+218 -19 lines)",
          statusLines: [
            " M apps/storybook/src/tui/scenes/managementAndSafetyModals.ts",
            " M apps/storybook/stories/terminal/WorkspaceModals.stories.ts",
            " M apps/storybook/stories/terminal/DiagnosticsAndTeamModals.stories.ts",
            " M apps/storybook/stories/terminal/InteractiveAndSafetyModals.stories.ts",
            "?? apps/storybook/docs/modals-matrix.md"
          ],
          maxVisibleStatusLines: 6
        })
        const redraw = (): void => {
          renderWorktreeExitDialog(ctx.renderer, host, theme, controller.getState())
          ctx.renderer.requestRender()
        }
        redraw()
        return {
          onKey: (input: TuiSceneKeyInput) => {
            controller.handleKey(browserKeyToModalKey(input))
            redraw()
          }
        }
      }
    }
  }
}

export const managementAndSafetyModalScenes: ReadonlyArray<TuiSceneDefinition<any>> = [
  workspaceModalsScene,
  diagnosticsAndTeamModalsScene,
  interactiveAndHelpModalsScene,
  safetyAndTrustDialogsScene
]
