import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { ToolApprovalRequest } from "../../../../psionic-code/src/chat/permissions.ts"
import type { PromptHistoryRecord } from "../../../../psionic-code/src/chat/history.ts"
import type {
  AvailableModelOption,
  ChatMessage
} from "../../../../psionic-code/src/chat/provider.ts"
import type { SavedSessionSummary } from "../../../../psionic-code/src/chat/transcript.ts"
import { makeSessionId } from "../../../../psionic-code/src/contracts/ids.ts"
import {
  ApprovalQueueController,
  renderApprovalPanel
} from "../../../../psionic-code/src/tui/approvalPanel.ts"
import {
  applyAutocompleteItem,
  applyAutocompleteTabLcp,
  BUILTIN_SLASH_COMMANDS,
  computeAutocompleteItems,
  preserveAutocompleteSelection,
  renderAutocompletePopup,
  type AutocompleteItem,
  type SkillAutocompleteOption
} from "../../../../psionic-code/src/tui/autocomplete.ts"
import {
  CopyPickerController,
  renderCopyPickerModal,
  type CopyPickerTabId
} from "../../../../psionic-code/src/tui/copyPicker.ts"
import {
  buildDiffFileEntryFromTexts,
  DiffModalController,
  renderDiffModal,
  type DiffModalSource
} from "../../../../psionic-code/src/tui/diffModal.ts"
import {
  GlobalSearchModalController,
  renderGlobalSearchModal,
  type GlobalSearchCategory,
  type GlobalSearchItem
} from "../../../../psionic-code/src/tui/globalSearchModal.ts"
import {
  HistorySearchModalController,
  renderHistorySearchModal,
  type HistorySearchTabId
} from "../../../../psionic-code/src/tui/historySearchModal.ts"
import {
  computePickerVisibleCount,
  ConfigModalController,
  createConfigModalState,
  createModelPickerState,
  createThemePickerState,
  formatEffortSliderBar,
  ModelPickerModalController,
  reduceInteractivePickerKey,
  renderConfigModal,
  renderInteractivePicker,
  renderTranscriptSearchOverlay,
  TranscriptSearchController,
  type ConfigModalTabId,
  type ModelEffortLevel
} from "../../../../psionic-code/src/tui/interactivePickers.ts"
import { PSIONIC_GLYPHS } from "../../../../psionic-code/src/tui/layout.ts"
import {
  ExportModalController,
  renderExportModal,
  type ExportModalTabId
} from "../../../../psionic-code/src/tui/modals/exportModal.ts"
import {
  computeResumeVisibleCount,
  createResumePickerState,
  reduceResumePickerKey,
  renderResumePicker
} from "../../../../psionic-code/src/tui/resumePicker.ts"
import {
  RewindModalController,
  renderRewindModal,
  type RewindModalStep,
  type RewindTurnTimelineItem
} from "../../../../psionic-code/src/tui/rewindModal.ts"
import {
  resolveThemePreset,
  type PsionicThemeTokens,
  type ThemePreferenceName
} from "../../../../psionic-code/src/tui/theme.ts"
import type { TuiThemePresetName } from "../types.ts"
import {
  browserKeyToModalKey,
  type TuiSceneDefinition
} from "../workerTypes.ts"

const FIXED_NOW_MS = Date.parse("2026-12-20T18:30:00.000Z")

const clearBoxChildren = (box: BoxRenderable): void => {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

const createStageHost = (
  renderer: CliRenderer,
  groundHex: string,
  id: string
): BoxRenderable => {
  const host = new BoxRenderable(renderer, {
    id,
    width: "100%",
    height: "100%",
    backgroundColor: groundHex,
    flexDirection: "column"
  })
  renderer.root.add(host)
  return host
}

const clampNumber = (raw: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : fallback
  return Math.max(min, Math.min(max, n))
}

const unwrapThemeTokens = (
  rawTheme: PsionicThemeTokens | { readonly tokens?: PsionicThemeTokens },
  themeName: TuiThemePresetName
): PsionicThemeTokens => {
  if ("surface" in rawTheme && rawTheme.surface !== undefined) {
    return rawTheme
  }
  const nested = (rawTheme as { readonly tokens?: PsionicThemeTokens }).tokens
  if (nested !== undefined) {
    return nested
  }
  const mappedPreset =
    themeName === "darklit" ? "dark" : themeName === "mono" ? "none" : themeName
  return resolveThemePreset(mappedPreset).tokens
}

// ============================================================================
// Shared Realistic Sample Fixtures (100% vendor-clean Psionic / Effect data)
// ============================================================================

const SAMPLE_LOCAL_MODELS: ReadonlyArray<AvailableModelOption> = [
  {
    id: "psionic-coder-32b-q8",
    label: "Psionic Coder 32B (Q8_0 · MLX)",
    provider: "psionic",
    protocol: "anthropic",
    baseUrl: "http://127.0.0.1:8080/v1",
    contextLimit: 131_072,
    status: "live",
    aliases: ["coder", "default"]
  },
  {
    id: "psionic-reasoner-70b-q4",
    label: "Psionic Reasoner 70B (Q4_K_M)",
    provider: "psionic",
    protocol: "anthropic",
    baseUrl: "http://127.0.0.1:8080/v1",
    contextLimit: 131_072,
    status: "local-installed",
    aliases: ["reasoner", "deep"]
  },
  {
    id: "psionic-fast-14b-mlx",
    label: "Psionic Fast 14B (FP16 · Metal)",
    provider: "psionic",
    protocol: "anthropic",
    baseUrl: "http://127.0.0.1:8080/v1",
    contextLimit: 65_536,
    status: "local-installed",
    aliases: ["fast", "haiku"]
  },
  {
    id: "qwen3-coder-30b-a3b",
    label: "Qwen3 Coder 30B-A3B MoE",
    provider: "local",
    protocol: "anthropic",
    baseUrl: "http://127.0.0.1:8080/v1",
    contextLimit: 131_072,
    status: "local-installed",
    aliases: ["qwen3", "moe"]
  },
  {
    id: "deepseek-r1-distill-32b",
    label: "DeepSeek R1 Distill 32B",
    provider: "psionic-mlx",
    protocol: "anthropic",
    baseUrl: "http://127.0.0.1:8080/v1",
    contextLimit: 65_536,
    status: "not-installed",
    aliases: ["r1"]
  }
]

const SAMPLE_WORKSPACE_FILES: ReadonlyArray<string> = [
  "packages/ui/src/TuiFrame.ts",
  "packages/ui/src/Button.ts",
  "packages/ui/src/Sidebar.ts",
  "packages/ui/src/Dialog.ts",
  "packages/ui/src/Markdown.ts",
  "packages/storybook-effect-ui/src/render.ts",
  "apps/psionic-code/src/tui/approvalPanel.ts",
  "apps/psionic-code/src/tui/autocomplete.ts",
  "apps/psionic-code/src/tui/interactivePickers.ts",
  "apps/psionic-code/src/tui/diffModal.ts",
  "apps/psionic-code/src/tui/rewindModal.ts",
  "apps/psionic-code/src/tui/globalSearchModal.ts"
]

const SAMPLE_SKILLS: ReadonlyArray<SkillAutocompleteOption> = [
  {
    name: "verify",
    description: "Run typecheck, unit tests, and deterministic snapshot verification",
    skillPath: "/workspace/openagents/.agents/skills/verify/SKILL.md",
    source: "workspace",
    argumentHint: "[package-or-filter]",
    userInvocable: true,
    enabled: true
  },
  {
    name: "tbench",
    description: "Execute Terminal-Bench evaluation suite against local Psionic model",
    skillPath: "/workspace/openagents/.agents/skills/tbench/SKILL.md",
    source: "workspace",
    argumentHint: "<task-id>",
    userInvocable: true,
    enabled: true
  },
  {
    name: "tui-audit",
    description: "Inspect OpenTUI renderable hierarchy, ANSI contrast, and keybindings",
    skillPath: "/workspace/openagents/.agents/skills/tui-audit/SKILL.md",
    source: "workspace",
    userInvocable: true,
    enabled: true
  },
  {
    name: "effect-schema",
    description: "Migrate runtime validators and RPC contracts to Effect Schema v4",
    skillPath: "/Users/dev/.openagents/skills/effect-schema/SKILL.md",
    source: "global",
    userInvocable: true,
    enabled: true
  },
  {
    name: "sql-explain",
    description: "Analyze SQLite/Postgres query plans and index selectivity",
    skillPath: "/Users/dev/.openagents/skills/sql-explain/SKILL.md",
    source: "bundled",
    argumentHint: "<query>",
    userInvocable: true,
    enabled: true
  }
]

const SAMPLE_CONVERSATION: ReadonlyArray<ChatMessage> = [
  {
    role: "user",
    content:
      "Add checkpoint restore support to the session controller and show a unified Myers diff before rewinding."
  },
  {
    role: "assistant",
    content: [
      "I wired deterministic turn checkpoints into `TurnSnapshotStore` and exposed a two-step restore workflow.",
      "",
      "```typescript",
      "export interface CheckpointSummary {",
      "  readonly turn: number",
      "  readonly checkpointId: string",
      "  readonly filesChanged: number",
      "  readonly addedLines: number",
      "  readonly removedLines: number",
      "}",
      "",
      "export const selectCheckpoint = (items: ReadonlyArray<CheckpointSummary>, turn: number) =>",
      "  items.find((entry) => entry.turn === turn)",
      "```",
      "",
      "Run the checkpoint verification suite to confirm snapshot hashes match:",
      "",
      "```bash",
      "bun test src/tui/rewindModal.test.ts src/tui/diffModal.test.ts",
      "```"
    ].join("\n")
  },
  {
    role: "user",
    content: "Also add an SQLite index for fast session checkpoint lookup by branch."
  },
  {
    role: "assistant",
    content: [
      "Added the composite checkpoint index and verified `SEARCH TABLE` plan output:",
      "",
      "```sql",
      "CREATE INDEX IF NOT EXISTS idx_session_checkpoints_branch_turn",
      "  ON session_checkpoints (git_branch, turn_number DESC);",
      "```",
      "",
      "Checkpoint restore latency stays under 1.2ms across 500 recorded turns."
    ].join("\n")
  }
]

// ============================================================================
// 1. tui-approval-panel
// ============================================================================

export type ApprovalScenario = "edit" | "destructive_bash" | "mcp_tool" | "typing_guard"

export interface ApprovalPanelSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly scenario: ApprovalScenario
}

const buildApprovalRequestsForScenario = (
  scenario: ApprovalScenario
): ReadonlyArray<ToolApprovalRequest> => {
  const editRequest: ToolApprovalRequest = {
    toolName: "edit",
    summary: "Update apps/psionic-code/src/tui/modalDispatcher.ts",
    reason: "Write access outside auto-approved read-only tools",
    rawArgs: JSON.stringify({
      filePath: "apps/psionic-code/src/tui/modalDispatcher.ts",
      startLine: 84,
      oldString: [
        "const priorityOrder = [\"modal\", \"sheet\"]",
        "if (activeOverlay.blocking) {",
        "  return false",
        "}"
      ].join("\n"),
      newString: [
        "const priorityOrder = [\"blocking\", \"modal\", \"sheet\", \"popover\"] as const",
        "if (activeOverlay.priority === \"blocking\") {",
        "  return routeBlockingModalKey(activeOverlay, key)",
        "}"
      ].join("\n")
    })
  }

  const destructiveBashRequest: ToolApprovalRequest = {
    toolName: "bash",
    summary: "Force-reset worktree and purge build artifacts",
    reason: "High-risk git history reset and recursive directory deletion detected",
    rawArgs: JSON.stringify({
      command: "git reset --hard origin/main && rm -rf dist/ .turbo/cache",
      description: "Reset local branch state to origin/main and clean build outputs"
    })
  }

  const mcpRequest: ToolApprovalRequest = {
    toolName: "mcp__postgres_staging__execute_migration",
    summary: "Apply telemetry column migration on staging database",
    workerId: "worker_schema_2",
    workerName: "schema-auditor",
    reason: "External MCP server mutation requires operator approval",
    rawArgs: JSON.stringify({
      database: "psionic_staging",
      statement:
        "ALTER TABLE turn_metrics ADD COLUMN IF NOT EXISTS cache_hit_bps INTEGER NOT NULL DEFAULT 0;",
      dryRun: false
    })
  }

  switch (scenario) {
    case "destructive_bash":
      return [destructiveBashRequest, editRequest]
    case "mcp_tool":
      return [mcpRequest, editRequest]
    case "typing_guard":
      return [editRequest, mcpRequest]
    case "edit":
    default:
      return [editRequest, destructiveBashRequest]
  }
}

const approvalPanelScene: TuiSceneDefinition<ApprovalPanelSceneArgs> = {
  id: "tui-approval-panel",
  title: "Permission Approval Panel",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 96,
    rows: 24,
    scenario: "edit"
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 96, 60, 140),
    rows: clampNumber(args.rows, 24, 14, 44)
  }),
  mount: ({ renderer, args, theme: rawTheme, themeName }) => {
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const scenario: ApprovalScenario =
      args.scenario === "destructive_bash" ||
      args.scenario === "mcp_tool" ||
      args.scenario === "typing_guard"
        ? args.scenario
        : "edit"

    let composerText =
      scenario === "typing_guard"
        ? "wait — also preserve focus restoration when Esc closes nested popovers"
        : ""
    let lastDecisionBanner: string | undefined

    const host = createStageHost(renderer, theme.surface.ground, "scene-approval-host")
    host.paddingLeft = 1
    host.paddingRight = 1

    const statusLine = new TextRenderable(renderer, {
      width: "100%",
      height: 1,
      truncate: true
    })
    const panelContainer = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column"
    })
    const composerStrip = new TextRenderable(renderer, {
      width: "100%",
      height: 1,
      truncate: true
    })

    host.add(statusLine)
    host.add(panelContainer)
    host.add(composerStrip)

    const seedQueue = (ctrl: ApprovalQueueController): void => {
      for (const req of buildApprovalRequestsForScenario(scenario)) {
        void ctrl.enqueueStructured(req, FIXED_NOW_MS)
      }
    }

    const controller = new ApprovalQueueController({
      persistRulesInternally: false,
      passthroughComposerOnTypingGuard: false,
      now: () => FIXED_NOW_MS,
      onDecision: (resolution) => {
        lastDecisionBanner = `Resolved ${resolution.request.toolName} → ${resolution.action}`
      }
    })

    seedQueue(controller)
    if (scenario === "typing_guard") {
      controller.setComposerFocused(true)
      controller.setComposerText(composerText)
    } else {
      controller.focusApprovalPanel()
    }

    const syncView = (): void => {
      if (!controller.hasPending()) {
        seedQueue(controller)
        controller.focusApprovalPanel()
      }
      const focusState = controller.isPanelFocused()
        ? "approval focused (↑↓ select · Enter confirm · Tab feedback · Ctrl+E explain)"
        : "composer focused (typing guard active — press Tab or Alt+A to focus approval)"
      statusLine.content = lastDecisionBanner
        ? t`${bold(fg(theme.feedback.success)("✓ "))}${fg(theme.text.secondary)(lastDecisionBanner)}  ${fg(theme.text.muted)(`· ${focusState}`)}`
        : t`${fg(theme.text.muted)(`Scenario: ${scenario} · ${focusState}`)}`

      renderApprovalPanel(renderer, panelContainer, theme, controller, {
        composerText,
        nowMs: FIXED_NOW_MS
      })

      composerStrip.content =
        composerText.length > 0
          ? t`${bold(fg(theme.text.accent)(`${PSIONIC_GLYPHS.pointer} `))}${fg(theme.text.primary)(composerText)}`
          : t`${fg(theme.text.subtle)(`${PSIONIC_GLYPHS.pointer} Composer idle (approval panel owns keyboard focus)`)}`
    }

    syncView()

    return {
      onKey: (rawKey) => {
        const modalKey = browserKeyToModalKey(rawKey)
        controller.handleKey(modalKey, {
          nowMs: FIXED_NOW_MS,
          composerText
        })
        if (controller.isPanelFocused() && scenario === "typing_guard") {
          composerText = ""
          controller.setComposerText("")
        }
        syncView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

// ============================================================================
// 2. tui-autocomplete-popup
// ============================================================================

export type AutocompleteTriggerKind = "slash" | "file" | "skill"

export interface AutocompleteSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly trigger: AutocompleteTriggerKind
  readonly query: string
}

const initialComposerInputForTrigger = (
  trigger: AutocompleteTriggerKind,
  rawQuery: string
): string => {
  const trimmed = rawQuery.trim()
  if (trigger === "file") {
    if (trimmed.startsWith("@")) return `Inspect ${trimmed}`
    return trimmed.length > 0 ? `Inspect @packages/ui/${trimmed}` : "Inspect @packages/ui/"
  }
  if (trigger === "skill") {
    if (trimmed.startsWith("$")) return trimmed
    return trimmed.length > 0 ? `$${trimmed}` : "$"
  }
  if (trimmed.startsWith("/")) return trimmed
  return trimmed.length > 0 ? `/${trimmed}` : "/"
}

const autocompletePopupScene: TuiSceneDefinition<AutocompleteSceneArgs> = {
  id: "tui-autocomplete-popup",
  title: "Composer Autocomplete Popup",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 92,
    rows: 15,
    trigger: "slash",
    query: ""
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 92, 56, 136),
    rows: clampNumber(args.rows, 15, 10, 28)
  }),
  mount: ({ renderer, args, theme: rawTheme, themeName }) => {
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const trigger: AutocompleteTriggerKind =
      args.trigger === "file" || args.trigger === "skill" ? args.trigger : "slash"
    const rawQuery = typeof args.query === "string" ? args.query : ""

    let inputText = initialComposerInputForTrigger(trigger, rawQuery)
    let selectedIndex = 0
    let items: ReadonlyArray<AutocompleteItem> = []

    const recompute = (prevItems: ReadonlyArray<AutocompleteItem>, prevIdx: number): void => {
      const next = computeAutocompleteItems(inputText, {
        cursorOffset: inputText.length,
        commands: BUILTIN_SLASH_COMMANDS,
        workspaceFiles: SAMPLE_WORKSPACE_FILES,
        workspaceDirs: ["packages/ui/src", "packages/ui", "apps/psionic-code/src/tui"],
        includeDirectories: true,
        skills: SAMPLE_SKILLS,
        recentSkillSelections: ["verify", "tbench"],
        models: SAMPLE_LOCAL_MODELS,
        activeModel: {
          id: SAMPLE_LOCAL_MODELS[0]!.id,
          baseUrl: SAMPLE_LOCAL_MODELS[0]!.baseUrl
        },
        limit: 8
      })
      items = next
      selectedIndex =
        prevItems.length > 0
          ? preserveAutocompleteSelection(prevItems, prevIdx, next)
          : next.findIndex((it) => !it.isHint)
      if (selectedIndex < 0) selectedIndex = 0
    }

    recompute([], 0)

    const host = createStageHost(renderer, theme.surface.ground, "scene-autocomplete-host")
    host.paddingLeft = 1
    host.paddingRight = 1

    const headerRow = new TextRenderable(renderer, {
      width: "100%",
      height: 1,
      truncate: true
    })
    const composerBox = new BoxRenderable(renderer, {
      width: "100%",
      border: true,
      borderStyle: "rounded",
      borderColor: theme.border.promptActive,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "column"
    })
    const composerTextLine = new TextRenderable(renderer, {
      width: "100%",
      height: 1,
      truncate: true
    })
    composerBox.add(composerTextLine)

    const popupBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column"
    })

    host.add(headerRow)
    host.add(composerBox)
    host.add(popupBox)

    const syncView = (): void => {
      const modeTitle =
        trigger === "file"
          ? "@ Workspace File Mention"
          : trigger === "skill"
            ? "$ Skill Invocation"
            : "/ Slash Command Palette"
      headerRow.content = t`${bold(fg(theme.text.accent)(modeTitle))}  ${fg(theme.text.muted)(`(${items.length} suggestions · ↑↓ cycle · Tab complete · type to filter)`)}`
      composerTextLine.content = t`${bold(fg(theme.text.accent)(`${PSIONIC_GLYPHS.pointer} `))}${fg(theme.text.userPrompt)(inputText)}${fg(theme.text.accent)("█")}`
      renderAutocompletePopup(renderer, popupBox, theme, items, selectedIndex)
    }

    syncView()

    const stepSelection = (delta: 1 | -1): void => {
      const selectableIndices = items
        .map((item, idx) => ({ item, idx }))
        .filter((entry) => !entry.item.isHint)
        .map((entry) => entry.idx)
      if (selectableIndices.length === 0) return
      const curPos = selectableIndices.indexOf(selectedIndex)
      const nextPos =
        curPos === -1
          ? 0
          : (curPos + delta + selectableIndices.length) % selectableIndices.length
      selectedIndex = selectableIndices[nextPos] ?? 0
    }

    return {
      onKey: (rawKey) => {
        const key = browserKeyToModalKey(rawKey)
        const name = key.name ?? ""
        if (name === "down" || (key.ctrl && name === "n")) {
          stepSelection(1)
        } else if (name === "up" || (key.ctrl && name === "p")) {
          stepSelection(-1)
        } else if (name === "tab") {
          const prevItems = items
          const prevIdx = selectedIndex
          const lcp = applyAutocompleteTabLcp(inputText, items, selectedIndex)
          inputText = lcp.text
          recompute(prevItems, prevIdx)
        } else if (name === "return") {
          const chosen = items[selectedIndex]
          if (chosen && !chosen.isHint) {
            const prevItems = items
            const prevIdx = selectedIndex
            inputText = applyAutocompleteItem(inputText, chosen)
            recompute(prevItems, prevIdx)
          }
        } else if (name === "backspace") {
          if (inputText.length > 1) {
            const prevItems = items
            const prevIdx = selectedIndex
            inputText = inputText.slice(0, -1)
            recompute(prevItems, prevIdx)
          }
        } else if (!key.ctrl && !key.meta && key.sequence && key.sequence.length === 1) {
          const prevItems = items
          const prevIdx = selectedIndex
          inputText += key.sequence
          recompute(prevItems, prevIdx)
        }
        syncView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

// ============================================================================
// 3. tui-interactive-pickers
// ============================================================================

export type InteractivePickerSceneKind = "model" | "theme" | "config" | "transcript_search"

export interface InteractivePickersSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly pickerKind: InteractivePickerSceneKind
  readonly query: string
  readonly effortLevel: ModelEffortLevel
  readonly configTab: ConfigModalTabId
}

const interactivePickersScene: TuiSceneDefinition<InteractivePickersSceneArgs> = {
  id: "tui-interactive-pickers",
  title: "Interactive Model, Theme, Config & Transcript Search Pickers",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 96,
    rows: 24,
    pickerKind: "model",
    query: "",
    effortLevel: "high",
    configTab: "config"
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 96, 60, 140),
    rows: clampNumber(args.rows, 24, 14, 42)
  }),
  mount: ({ renderer, args, cols, rows, theme: rawTheme, themeName }) => {
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const pickerKind: InteractivePickerSceneKind =
      args.pickerKind === "theme" ||
      args.pickerKind === "config" ||
      args.pickerKind === "transcript_search"
        ? args.pickerKind
        : "model"
    const initialQuery = typeof args.query === "string" ? args.query : ""
    const effortLevel: ModelEffortLevel =
      args.effortLevel === "low" ||
      args.effortLevel === "medium" ||
      args.effortLevel === "high" ||
      args.effortLevel === "max"
        ? args.effortLevel
        : "high"
    const configTab: ConfigModalTabId =
      args.configTab === "status" || args.configTab === "usage" ? args.configTab : "config"

    const host = createStageHost(renderer, theme.surface.ground, "scene-interactive-pickers-host")
    host.paddingLeft = 1
    host.paddingRight = 1

    if (pickerKind === "model") {
      // Seed initial state via createModelPickerState + drive live via ModelPickerModalController
      const seededState = createModelPickerState({
        models: SAMPLE_LOCAL_MODELS,
        activeModel: {
          id: SAMPLE_LOCAL_MODELS[0]!.id,
          baseUrl: SAMPLE_LOCAL_MODELS[0]!.baseUrl
        },
        searchQuery: initialQuery,
        effortLevel
      })
      const visibleCount = computePickerVisibleCount(rows - 2, false, true)
      const controller = new ModelPickerModalController({
        models: SAMPLE_LOCAL_MODELS,
        activeModel: {
          id: SAMPLE_LOCAL_MODELS[0]!.id,
          baseUrl: SAMPLE_LOCAL_MODELS[0]!.baseUrl
        },
        searchQuery: seededState.searchQuery,
        effortLevel: seededState.effortLevel,
        visibleCount
      })

      const pickerBox = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      const effortFooter = new TextRenderable(renderer, {
        width: "100%",
        height: 1,
        truncate: true
      })
      host.add(pickerBox)
      host.add(effortFooter)

      const syncModelView = (): void => {
        renderInteractivePicker(renderer, pickerBox, theme, {
          state: controller.getState(),
          viewportWidth: cols - 2,
          viewportHeight: rows - 2,
          onSelectItem: () => {}
        })
        effortFooter.content = t`${fg(theme.text.muted)("  Reasoning Effort (←/→): ")}${bold(fg(theme.text.accent)(formatEffortSliderBar(controller.getEffortLevel())))}`
      }

      syncModelView()

      return {
        onKey: (rawKey) => {
          controller.handleKey(browserKeyToModalKey(rawKey))
          syncModelView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    if (pickerKind === "theme") {
      const activeThemePref: ThemePreferenceName =
        themeName === "light" || themeName === "light-daltonized" || themeName === "light-ansi"
          ? "light"
          : themeName === "mono"
            ? "none"
            : "dark"
      let state = createThemePickerState({
        activeTheme: activeThemePref,
        osScheme: "dark"
      })
      if (initialQuery.length > 0) {
        state = { ...state, searchQuery: initialQuery }
      }
      const pickerBox = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      host.add(pickerBox)

      const syncThemeView = (): void => {
        renderInteractivePicker(renderer, pickerBox, theme, {
          state,
          viewportWidth: cols - 2,
          viewportHeight: rows - 1,
          onSelectItem: () => {}
        })
      }

      syncThemeView()

      return {
        onKey: (rawKey) => {
          const showPreview = state.showPreview && rows >= 18
          const visibleCount = computePickerVisibleCount(rows - 1, showPreview, false)
          const reduced = reduceInteractivePickerKey(
            state,
            browserKeyToModalKey(rawKey),
            visibleCount
          )
          state = reduced.state
          syncThemeView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    if (pickerKind === "config") {
      const configOptions = {
        initialTab: configTab,
        scope: "project" as const,
        statusInfo: {
          version: "0.9.4-local",
          sessionId: "sess_9f41c8e2",
          cwd: "/workspace/openagents",
          model: "psionic-coder-32b-q8",
          provider: "psionic",
          endpoint: "http://127.0.0.1:8080/v1",
          endpointHealthy: true,
          gitBranch: "feat/tui-storybook-pickers",
          permissionMode: "default" as const,
          mcpConnectedCount: 3,
          mcpTotalCount: 3,
          activeSkillsCount: 5,
          workspaceTrusted: true
        },
        usageInfo: {
          inputTokens: 48_920,
          outputTokens: 6_410,
          cachedInputTokens: 39_100,
          reasoningTokens: 1_840,
          turns: 9,
          toolCalls: 18,
          subagentRuns: 2,
          sessionDurationMs: 412_000,
          inferenceDurationMs: 68_400,
          avgTokensPerSec: 93.7,
          peakTokensPerSec: 118.4,
          contextUsedTokens: 55_330,
          contextWindowTokens: 131_072,
          models: [
            {
              model: "psionic-coder-32b-q8",
              provider: "psionic",
              turns: 7,
              inputTokens: 41_200,
              outputTokens: 5_490,
              cachedInputTokens: 34_000,
              avgTokensPerSec: 96.2
            },
            {
              model: "psionic-fast-14b-mlx",
              provider: "psionic",
              turns: 2,
              inputTokens: 7_720,
              outputTokens: 920,
              cachedInputTokens: 5_100,
              avgTokensPerSec: 142.8
            }
          ]
        },
        maxVisibleRows: Math.max(5, rows - 11)
      }
      // Validate initial state via createConfigModalState & mount interactive ConfigModalController
      const initialConfigState = createConfigModalState(configOptions)
      const controller = new ConfigModalController({
        ...configOptions,
        initialTab: initialConfigState.activeTab
      })
      const modalBox = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
      host.add(modalBox)

      const syncConfigView = (): void => {
        renderConfigModal(renderer, modalBox, theme, {
          controller,
          viewportWidth: cols - 2,
          viewportHeight: rows - 1
        })
      }

      syncConfigView()

      return {
        onKey: (rawKey) => {
          controller.handleKey(browserKeyToModalKey(rawKey))
          syncConfigView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    // pickerKind === "transcript_search"
    const searchController = new TranscriptSearchController()
    searchController.open(
      SAMPLE_CONVERSATION,
      initialQuery.length > 0 ? initialQuery : "checkpoint"
    )
    const searchBox = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
    host.add(searchBox)

    const syncSearchView = (): void => {
      renderTranscriptSearchOverlay(renderer, searchBox, theme, searchController, cols - 2)
    }

    syncSearchView()

    return {
      onKey: (rawKey) => {
        const modalKey = browserKeyToModalKey(rawKey)
        if (modalKey.name === "escape") {
          searchController.setQuery("")
        } else {
          searchController.handleKey(modalKey)
        }
        syncSearchView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

// ============================================================================
// 4. tui-resume-and-copy-pickers
// ============================================================================

export type ResumeOrCopyPickerKind = "resume" | "copy"

export interface ResumeAndCopyPickersSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly picker: ResumeOrCopyPickerKind
  readonly query: string
  readonly copyTab: CopyPickerTabId
}

const SAMPLE_SAVED_SESSIONS: ReadonlyArray<SavedSessionSummary> = [
  {
    sessionId: makeSessionId("sess_01jfk9x2a8"),
    filePath: "/workspace/.psionic/sessions/20261220-sess_01jfk9x2a8.jsonl",
    cwd: "/workspace/openagents",
    provider: "psionic",
    model: "psionic-coder-32b-q8",
    startedAt: "2026-12-20T17:45:00.000Z",
    updatedAt: "2026-12-20T18:26:00.000Z",
    turns: 14,
    firstPrompt: "Wire interactive OpenTUI approval queue and Myers diff preview into Storybook",
    totalTokens: 64_280,
    sessionName: "Storybook TUI Pickers & Modals",
    tags: ["tui", "storybook"]
  },
  {
    sessionId: makeSessionId("sess_01jfk4m9p1"),
    filePath: "/workspace/.psionic/sessions/20261220-sess_01jfk4m9p1.jsonl",
    cwd: "/workspace/openagents",
    provider: "psionic",
    model: "psionic-reasoner-70b-q4",
    startedAt: "2026-12-20T15:10:00.000Z",
    updatedAt: "2026-12-20T16:42:00.000Z",
    turns: 22,
    firstPrompt: "Audit AST shell command permission rules for subcommand redirections",
    totalTokens: 118_940,
    sessionName: "Shell AST Permission Guard",
    tags: ["security", "permissions"]
  },
  {
    sessionId: makeSessionId("sess_01jfhw8r3c"),
    filePath: "/workspace/.psionic/sessions/20261219-sess_01jfhw8r3c.jsonl",
    cwd: "/workspace/openagents/packages/ui",
    provider: "psionic",
    model: "psionic-coder-32b-q8",
    startedAt: "2026-12-19T20:00:00.000Z",
    updatedAt: "2026-12-19T21:15:00.000Z",
    turns: 9,
    firstPrompt: "Optimize run-length span encoding in TuiFrame for 120fps terminal playback",
    totalTokens: 41_300,
    sessionName: "TuiFrame Span Codec",
    tags: ["perf", "ui"]
  },
  {
    sessionId: makeSessionId("sess_01jfg7k2v5"),
    filePath: "/workspace/.psionic/sessions/20261218-sess_01jfg7k2v5.jsonl",
    cwd: "/workspace/effect-rpc-bench",
    provider: "local",
    model: "qwen3-coder-30b-a3b",
    startedAt: "2026-12-18T11:20:00.000Z",
    updatedAt: "2026-12-18T12:05:00.000Z",
    turns: 6,
    firstPrompt: "Benchmark streaming Effect RPC framing over Unix domain sockets",
    totalTokens: 28_750,
    sessionName: "Effect Socket Framing Bench"
  }
]

const resumeAndCopyPickersScene: TuiSceneDefinition<ResumeAndCopyPickersSceneArgs> = {
  id: "tui-resume-and-copy-pickers",
  title: "Session Resume & Fenced Code Copy Pickers",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 98,
    rows: 26,
    picker: "resume",
    query: "",
    copyTab: "all"
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 98, 64, 144),
    rows: clampNumber(args.rows, 26, 16, 44)
  }),
  mount: ({ renderer, args, cols, rows, theme: rawTheme, themeName }) => {
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const picker: ResumeOrCopyPickerKind = args.picker === "copy" ? "copy" : "resume"
    const initialQuery = typeof args.query === "string" ? args.query : ""
    const copyTab: CopyPickerTabId =
      args.copyTab === "code" || args.copyTab === "responses" ? args.copyTab : "all"

    const host = createStageHost(renderer, theme.surface.ground, "scene-resume-copy-host")
    host.paddingLeft = 1
    host.paddingRight = 1
    const container = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
    host.add(container)

    if (picker === "resume") {
      let state = createResumePickerState({
        sessions: SAMPLE_SAVED_SESSIONS,
        currentSessionId: SAMPLE_SAVED_SESSIONS[0]!.sessionId,
        showAllProjects: true,
        projectScope: "all",
        currentBranch: "feat/tui-storybook-pickers",
        currentCwd: "/workspace/openagents",
        currentWorktreeRoot: "/workspace/openagents",
        sessionBranches: {
          sess_01jfk9x2a8: "feat/tui-storybook-pickers",
          sess_01jfk4m9p1: "fix/shell-ast-guard",
          sess_01jfhw8r3c: "perf/tui-frame-spans",
          sess_01jfg7k2v5: "main"
        },
        sessionTitles: {
          sess_01jfk9x2a8: "Storybook TUI Pickers & Modals",
          sess_01jfk4m9p1: "Shell AST Permission Guard",
          sess_01jfhw8r3c: "TuiFrame Span Codec",
          sess_01jfg7k2v5: "Effect Socket Framing Bench"
        },
        searchQuery: initialQuery
      })

      const syncResumeView = (): void => {
        renderResumePicker(renderer, container, theme, {
          state,
          cwd: "/workspace/openagents",
          homeDir: "/workspace",
          nowMs: FIXED_NOW_MS,
          viewportWidth: cols - 2,
          viewportHeight: rows - 1,
          onSelectSession: () => {}
        })
      }

      syncResumeView()

      return {
        onKey: (rawKey) => {
          const visibleCount = computeResumeVisibleCount(rows - 1)
          const reduced = reduceResumePickerKey(
            state,
            browserKeyToModalKey(rawKey),
            visibleCount
          )
          state = reduced.state
          syncResumeView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    // picker === "copy"
    const controller = new CopyPickerController({
      messages: SAMPLE_CONVERSATION,
      initialTab: copyTab,
      maxVisibleRows: 6,
      previewViewportLines: Math.max(5, rows - 15),
      clipboardOptions: {
        isTTY: false,
        write: () => {},
        execFileSyncImpl: () => {}
      }
    })

    if (initialQuery.length > 0) {
      controller.handleKey({ name: "/", sequence: "/", ctrl: false, meta: false, shift: false })
      for (const ch of initialQuery) {
        controller.handleKey({
          name: ch.toLowerCase(),
          sequence: ch,
          ctrl: false,
          meta: false,
          shift: false
        })
      }
      controller.handleKey({ name: "return", sequence: "", ctrl: false, meta: false, shift: false })
    }

    const syncCopyView = (): void => {
      renderCopyPickerModal(renderer, container, theme, {
        controller,
        viewportWidth: cols - 2,
        viewportHeight: rows - 1
      })
    }

    syncCopyView()

    return {
      onKey: (rawKey) => {
        controller.handleKey(browserKeyToModalKey(rawKey))
        syncCopyView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

// ============================================================================
// 5. tui-diff-and-rewind-modals
// ============================================================================

export type DiffRewindExportModalKind = "diff" | "rewind" | "export"

export interface DiffAndRewindModalsSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly modal: DiffRewindExportModalKind
  readonly viewMode: "auto" | "unified" | "split"
  readonly rewindStep: RewindModalStep
  readonly exportTab: ExportModalTabId
}

const buildSampleDiffSources = (): ReadonlyArray<DiffModalSource> => {
  const stageFile = buildDiffFileEntryFromTexts(
    "apps/storybook/src/tui/TuiSceneStage.ts",
    [
      "export const TuiSceneStage = Html.component({",
      "  name: \"TuiSceneStage\",",
      "  props: TuiSceneStageProps,",
      "  model: TuiSceneStageModel,",
      "  message: TuiSceneStageMessage",
      "})"
    ].join("\n"),
    [
      "export const TuiSceneStage = Html.component({",
      "  name: \"TuiSceneStage\",",
      "  props: TuiSceneStageProps,",
      "  model: TuiSceneStageModel,",
      "  message: TuiSceneStageMessage,",
      "  restore: false",
      "})"
    ].join("\n")
  )

  const workerFile = buildDiffFileEntryFromTexts(
    "apps/storybook/src/tui/worker.ts",
    [
      "const RPC_PREFIX = \"__OA_TUI_RPC__:\"",
      "const MAX_SESSIONS = 8",
      "",
      "const captureSessionFrame = (session: ActiveSession) =>",
      "  encodeCapturedFrame(session.setup.captureSpans())",
      "",
      "const handleKeyOp = async (session: ActiveSession, key: string) => {",
      "  session.setup.mockInput.pressKey(key)",
      "  await session.setup.renderOnce()",
      "  return captureSessionFrame(session)",
      "}"
    ].join("\n"),
    [
      "const RPC_PREFIX = \"__OA_TUI_RPC__:\"",
      "const MAX_SESSIONS = 24",
      "",
      "const captureSessionFrame = (session: ActiveSession): TuiCapturedFrame =>",
      "  encodeCapturedFrame(session.setup.captureSpans(), {",
      "    defaultFg: session.defaultFg,",
      "    defaultBg: session.defaultBg,",
      "    trimBlankBottom: session.scene.trimBlankBottom !== false",
      "  })",
      "",
      "const handleKeyOp = async (session: ActiveSession, req: TuiKeyRpc) => {",
      "  if (session.mounted?.onKey !== undefined) {",
      "    await session.mounted.onKey(req)",
      "  } else {",
      "    session.setup.mockInput.pressKey(req.key)",
      "  }",
      "  await session.setup.renderOnce()",
      "  return captureSessionFrame(session)",
      "}"
    ].join("\n")
  )

  const frameFile = buildDiffFileEntryFromTexts(
    "packages/ui/src/TuiFrame.ts",
    [
      "const cursorStyle = showCursor ? \"underline\" : \"none\"",
      "return renderTerminalRows(frame.lines, cursorStyle)"
    ].join("\n"),
    [
      "const cursorStyle = showCursor ? \"block\" : \"none\"",
      "const ariaLabel = interactive ? `${title} (interactive terminal)` : title",
      "return renderTerminalRows(frame.lines, cursorStyle, ariaLabel)"
    ].join("\n")
  )

  return [
    {
      id: "uncommitted",
      label: "Working Tree",
      kind: "uncommitted",
      files: [workerFile, stageFile, frameFile]
    },
    {
      id: "staged",
      label: "Staged",
      kind: "staged",
      files: [stageFile]
    },
    {
      id: "turn-4",
      label: "Turn #4",
      kind: "turn",
      turnNumber: 4,
      promptPreview: "Wire live RPC session cache and span trimming into worker.ts",
      files: [workerFile, frameFile]
    }
  ]
}

const SAMPLE_REWIND_ITEMS: ReadonlyArray<RewindTurnTimelineItem> = [
  {
    snapshot: {
      id: "ckpt_turn_1",
      turn: 1,
      transcriptHeadUuid: "msg_u_01",
      historyLengthBefore: 0,
      turnsBefore: 0,
      promptPreview: "Scaffold TuiFrame span schema and Darklit OKLCH theme tokens",
      startedAt: "2026-12-20T17:50:00.000Z",
      committed: true,
      files: {}
    },
    diffStats: {
      targetTurn: 1,
      turnsCount: 4,
      filesChanged: 4,
      addedLines: 186,
      removedLines: 24,
      summary: "4 files changed (+186 -24)",
      files: [
        {
          filePath: "/workspace/openagents/packages/ui/src/TuiFrame.ts",
          displayPath: "packages/ui/src/TuiFrame.ts",
          status: "created",
          addedLines: 112,
          removedLines: 0
        },
        {
          filePath: "/workspace/openagents/apps/storybook/src/tui/worker.ts",
          displayPath: "apps/storybook/src/tui/worker.ts",
          status: "modified",
          addedLines: 74,
          removedLines: 24
        }
      ]
    },
    selector: { kind: "to-turn", turn: 1 }
  },
  {
    snapshot: {
      id: "ckpt_turn_2",
      turn: 2,
      transcriptHeadUuid: "msg_u_02",
      historyLengthBefore: 2,
      turnsBefore: 1,
      promptPreview: "Add interactive keyboard forwarding and session eviction in worker.ts",
      startedAt: "2026-12-20T18:04:00.000Z",
      committed: true,
      files: {}
    },
    diffStats: {
      targetTurn: 2,
      turnsCount: 3,
      filesChanged: 2,
      addedLines: 68,
      removedLines: 15,
      summary: "2 files changed (+68 -15)",
      files: [
        {
          filePath: "/workspace/openagents/apps/storybook/src/tui/worker.ts",
          displayPath: "apps/storybook/src/tui/worker.ts",
          status: "modified",
          addedLines: 52,
          removedLines: 12
        },
        {
          filePath: "/workspace/openagents/apps/storybook/src/tui/TuiSceneStage.ts",
          displayPath: "apps/storybook/src/tui/TuiSceneStage.ts",
          status: "modified",
          addedLines: 16,
          removedLines: 3
        }
      ]
    },
    selector: { kind: "to-turn", turn: 2 }
  },
  {
    snapshot: {
      id: "ckpt_turn_3",
      turn: 3,
      transcriptHeadUuid: "msg_u_03",
      historyLengthBefore: 4,
      turnsBefore: 2,
      promptPreview: "Mount interactive pickers, approvals, and search modals for Slice 2",
      startedAt: "2026-12-20T18:19:00.000Z",
      committed: true,
      files: {}
    },
    diffStats: {
      targetTurn: 3,
      turnsCount: 2,
      filesChanged: 1,
      addedLines: 34,
      removedLines: 6,
      summary: "1 file changed (+34 -6)",
      files: [
        {
          filePath: "/workspace/openagents/apps/storybook/src/tui/scenes/pickersAndSearchModals.ts",
          displayPath: "apps/storybook/src/tui/scenes/pickersAndSearchModals.ts",
          status: "modified",
          addedLines: 34,
          removedLines: 6
        }
      ]
    },
    selector: { kind: "to-turn", turn: 3 }
  }
]

const diffAndRewindModalsScene: TuiSceneDefinition<DiffAndRewindModalsSceneArgs> = {
  id: "tui-diff-and-rewind-modals",
  title: "Turn Diff, Checkpoint Rewind & Conversation Export Modals",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 104,
    rows: 28,
    modal: "diff",
    viewMode: "auto",
    rewindStep: "select-turn",
    exportTab: "options"
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 104, 68, 152),
    rows: clampNumber(args.rows, 28, 18, 46)
  }),
  mount: (ctx) => {
    const { renderer, args, cols, rows, theme: rawTheme, themeName } = ctx
    if (args.modal === "global" || args.modal === "history") {
      return globalAndHistorySearchModalsScene.mount(
        ctx as unknown as Parameters<typeof globalAndHistorySearchModalsScene.mount>[0]
      )
    }
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const modal: DiffRewindExportModalKind =
      args.modal === "rewind" || args.modal === "export" ? args.modal : "diff"
    const viewMode =
      args.viewMode === "unified" || args.viewMode === "split" ? args.viewMode : "auto"
    const rewindStep: RewindModalStep =
      args.rewindStep === "select-action" ? "select-action" : "select-turn"
    const exportTab: ExportModalTabId = args.exportTab === "preview" ? "preview" : "options"

    const host = createStageHost(renderer, theme.surface.ground, "scene-diff-rewind-export-host")
    host.paddingLeft = 1
    host.paddingRight = 1
    const container = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
    host.add(container)

    if (modal === "diff") {
      const controller = new DiffModalController({
        sources: buildSampleDiffSources(),
        initialSourceId: "uncommitted",
        initialFocusPane: "files",
        initialViewMode: viewMode,
        viewportWidth: cols - 2,
        maxVisibleFiles: 5,
        diffViewportLines: Math.max(6, rows - 13),
        showLineNumbers: true
      })

      const syncDiffView = (): void => {
        renderDiffModal(renderer, container, theme, {
          controller,
          viewportWidth: cols - 2,
          viewportHeight: rows - 1
        })
      }

      syncDiffView()

      return {
        onKey: (rawKey) => {
          controller.handleKey(browserKeyToModalKey(rawKey))
          syncDiffView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    if (modal === "rewind") {
      let lastOutcome = ""
      const controller = new RewindModalController({
        items: SAMPLE_REWIND_ITEMS,
        cwd: "/workspace/openagents",
        maxVisibleTurns: 5,
        initialTurnNumber: 2,
        onResolve: (res) => {
          lastOutcome =
            res.action === "cancel"
              ? "Rewind cancelled"
              : `Selected restore mode: ${res.action}${res.targetTurn ? ` → Turn #${res.targetTurn.turn}` : ""}`
        }
      })

      if (rewindStep === "select-action") {
        controller.handleKey({
          name: "return",
          sequence: "",
          ctrl: false,
          meta: false,
          shift: false
        })
      }

      const statusBanner = new TextRenderable(renderer, {
        width: "100%",
        height: 1,
        truncate: true
      })
      host.add(statusBanner)

      const syncRewindView = (): void => {
        renderRewindModal(renderer, container, theme, controller.getState())
        statusBanner.content =
          lastOutcome.length > 0
            ? t`${bold(fg(theme.feedback.success)("✓ "))}${fg(theme.text.secondary)(lastOutcome)}`
            : t`${fg(theme.text.muted)("  ↑↓ select checkpoint · Enter choose restore mode · Esc step back")}`
      }

      syncRewindView()

      return {
        onKey: (rawKey) => {
          controller.handleKey(browserKeyToModalKey(rawKey))
          syncRewindView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    // modal === "export"
    let exportBanner = ""
    const controller = new ExportModalController({
      sessionId: "sess_01jfk9x2a8",
      cwd: "/workspace/openagents",
      homeDir: "/workspace",
      model: "psionic-coder-32b-q8",
      provider: "psionic",
      history: SAMPLE_CONVERSATION,
      startedAt: "2026-12-20T17:45:00.000Z",
      totalInputTokens: 48_920,
      totalOutputTokens: 6_410,
      initialDestination: "file",
      initialFormat: "markdown",
      previewViewportLines: Math.max(6, rows - 12),
      onExport: (res) => {
        exportBanner = `Prepared ${res.format} export → ${res.destination === "file" ? res.filePath : "clipboard"}`
      }
    })

    if (exportTab === "preview") {
      controller.handleKey({
        name: "tab",
        sequence: "",
        ctrl: false,
        meta: false,
        shift: false
      })
    }

    const statusBanner = new TextRenderable(renderer, {
      width: "100%",
      height: 1,
      truncate: true
    })
    host.add(statusBanner)

    const syncExportView = (): void => {
      renderExportModal(renderer, container, theme, controller.getState())
      statusBanner.content =
        exportBanner.length > 0
          ? t`${bold(fg(theme.feedback.success)("✓ "))}${fg(theme.text.secondary)(exportBanner)}`
          : t`${fg(theme.text.muted)("  Tab toggle Options/Preview · ↑↓ field · ←→/Space cycle format & destination")}`
    }

    syncExportView()

    return {
      onKey: (rawKey) => {
        controller.handleKey(browserKeyToModalKey(rawKey))
        syncExportView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

// ============================================================================
// 6. tui-global-and-history-search-modals
// ============================================================================

export type GlobalOrHistoryModalKind = "global" | "history"

export interface GlobalAndHistorySearchSceneArgs extends Record<string, unknown> {
  readonly theme: TuiThemePresetName
  readonly cols: number
  readonly rows: number
  readonly modal: GlobalOrHistoryModalKind
  readonly query: string
  readonly category: GlobalSearchCategory
  readonly historyTab: HistorySearchTabId
}

const SAMPLE_GLOBAL_SKILL_ITEMS: ReadonlyArray<GlobalSearchItem> = SAMPLE_SKILLS.map((s) => ({
  id: `skill:${s.name}`,
  category: "skills",
  title: `/${s.name}`,
  subtitle: s.description,
  badge: s.source ?? "workspace",
  keywords: [s.name, s.description ?? "", s.source ?? ""],
  preview: [
    `Skill: /${s.name}${s.argumentHint ? ` ${s.argumentHint}` : ""}`,
    `Source: ${s.source ?? "workspace"} (${s.skillPath})`,
    "",
    s.description ?? ""
  ].join("\n")
}))

const SAMPLE_HISTORY_RECORDS: ReadonlyArray<PromptHistoryRecord> = [
  {
    display: "Wire live ArrowUp/ArrowDown keyboard routing into TuiSceneStage",
    timestamp: FIXED_NOW_MS - 2 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk9x2a8",
    mode: "prompt"
  },
  {
    display: "!bun test src/tui/globalSearchModal.test.ts src/tui/historySearchModal.test.ts",
    timestamp: FIXED_NOW_MS - 7 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk9x2a8",
    mode: "bash"
  },
  {
    display: "!bun test src/tui/globalSearchModal.test.ts src/tui/historySearchModal.test.ts",
    timestamp: FIXED_NOW_MS - 19 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk9x2a8",
    mode: "bash"
  },
  {
    display: "/compact preserve Myers diff hunks and permission rule decisions",
    timestamp: FIXED_NOW_MS - 34 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk4m9p1",
    mode: "command"
  },
  {
    display: "Audit shell AST tokenizer for heredocs, subshells, and destructive git flags",
    timestamp: FIXED_NOW_MS - 95 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk4m9p1",
    mode: "prompt",
    pastedContents: [
      {
        id: 1,
        token: "[Pasted text #1 +42 lines]",
        hash: "sha256:81c4f9b2",
        lineCount: 42,
        charCount: 1640
      }
    ]
  },
  {
    display: "!pnpm --dir apps/storybook check",
    timestamp: FIXED_NOW_MS - 140 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk9x2a8",
    mode: "bash"
  },
  {
    display: "!pnpm --dir apps/storybook check",
    timestamp: FIXED_NOW_MS - 180 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfk9x2a8",
    mode: "bash"
  },
  {
    display: "!pnpm --dir apps/storybook check",
    timestamp: FIXED_NOW_MS - 210 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfhw8r3c",
    mode: "bash"
  },
  {
    display: "/model psionic-reasoner-70b-q4",
    timestamp: FIXED_NOW_MS - 320 * 60_000,
    project: "/workspace/openagents",
    sessionId: "sess_01jfhw8r3c",
    mode: "command"
  }
]

const globalAndHistorySearchModalsScene: TuiSceneDefinition<GlobalAndHistorySearchSceneArgs> = {
  id: "tui-global-and-history-search-modals",
  title: "Global Command/File/Session Search & Ctrl+R History Modals",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 100,
    rows: 26,
    modal: "global",
    query: "",
    category: "all",
    historyTab: "all"
  },
  resolveSize: (args) => ({
    cols: clampNumber(args.cols, 100, 66, 148),
    rows: clampNumber(args.rows, 26, 18, 44)
  }),
  mount: (ctx) => {
    const { renderer, args, cols, rows, theme: rawTheme, themeName } = ctx
    if (args.modal === "diff" || args.modal === "rewind" || args.modal === "export") {
      return diffAndRewindModalsScene.mount(
        ctx as unknown as Parameters<typeof diffAndRewindModalsScene.mount>[0]
      )
    }
    const theme = unwrapThemeTokens(rawTheme, themeName)
    const modal: GlobalOrHistoryModalKind = args.modal === "history" ? "history" : "global"
    const initialQuery = typeof args.query === "string" ? args.query : ""
    const category: GlobalSearchCategory =
      args.category === "commands" ||
      args.category === "files" ||
      args.category === "sessions" ||
      args.category === "skills" ||
      args.category === "mcp"
        ? args.category
        : "all"
    const historyTab: HistorySearchTabId =
      args.historyTab === "prompt" ||
      args.historyTab === "bash" ||
      args.historyTab === "command"
        ? args.historyTab
        : "all"

    const host = createStageHost(renderer, theme.surface.ground, "scene-global-history-search-host")
    host.paddingLeft = 1
    host.paddingRight = 1

    if (modal === "global") {
      const controller = new GlobalSearchModalController({
        commands: BUILTIN_SLASH_COMMANDS,
        files: SAMPLE_WORKSPACE_FILES,
        sessions: [
          {
            id: "sess_01jfk9x2a8",
            title: "Storybook TUI Pickers & Modals",
            summary: "Mount live OpenTUI scenes with interactive keyboard routing",
            branch: "feat/tui-storybook-pickers",
            turnCount: 14,
            updatedAt: "4m ago"
          },
          {
            id: "sess_01jfk4m9p1",
            title: "Shell AST Permission Guard",
            summary: "Detect destructive git operations and shell redirects",
            branch: "fix/shell-ast-guard",
            turnCount: 22,
            updatedAt: "2h ago"
          },
          {
            id: "sess_01jfhw8r3c",
            title: "TuiFrame Span Codec",
            summary: "Compact run-length cell span serialization for Darklit v2",
            branch: "perf/tui-frame-spans",
            turnCount: 9,
            updatedAt: "yesterday"
          }
        ],
        items: SAMPLE_GLOBAL_SKILL_ITEMS,
        mcpPrompts: [
          {
            server: "postgres-staging",
            name: "inspect-slow-queries",
            description: "Summarize top p99 SQL statements from pg_stat_statements",
            arguments: [{ name: "min_ms", required: false }]
          },
          {
            server: "linear-tracker",
            name: "triage-open-regressions",
            description: "Group untriaged P0/P1 issues by subsystem owner"
          }
        ],
        initialCategory: category,
        initialQuery,
        maxVisibleRows: Math.max(4, rows - 16),
        previewViewportLines: 5
      })

      const syncGlobalView = (): void => {
        clearBoxChildren(host)
        host.add(renderGlobalSearchModal(renderer, controller.getState(), theme))
      }

      syncGlobalView()

      return {
        onKey: (rawKey) => {
          controller.handleKey(browserKeyToModalKey(rawKey))
          syncGlobalView()
        },
        dispose: () => {
          clearBoxChildren(host)
        }
      }
    }

    // modal === "history"
    const controller = new HistorySearchModalController({
      records: SAMPLE_HISTORY_RECORDS,
      initialQuery,
      initialTab: historyTab,
      maxVisibleRows: Math.max(4, rows - 15),
      previewViewportLines: 4,
      previewWrapWidth: Math.max(36, cols - 10),
      now: () => FIXED_NOW_MS
    })

    const syncHistoryView = (): void => {
      clearBoxChildren(host)
      host.add(renderHistorySearchModal(renderer, controller.getState(), theme))
    }

    syncHistoryView()

    return {
      onKey: (rawKey) => {
        controller.handleKey(browserKeyToModalKey(rawKey))
        syncHistoryView()
      },
      dispose: () => {
        clearBoxChildren(host)
      }
    }
  }
}

export const pickersAndSearchModalScenes: ReadonlyArray<TuiSceneDefinition<any>> = [
  approvalPanelScene,
  autocompletePopupScene,
  interactivePickersScene,
  resumeAndCopyPickersScene,
  diffAndRewindModalsScene,
  globalAndHistorySearchModalsScene
]
