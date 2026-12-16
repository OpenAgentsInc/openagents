import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import type { PromptHistoryRecord } from "../src/chat/history.ts"
import { BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS, type ChatEndpoint } from "../src/chat/provider.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import type { SlashCommandDescriptor } from "../src/tui/autocomplete.ts"
import {
  DoubleEscClearGuard,
  GhostSuggestionController,
  computeBashHistoryGhostSuggestion,
  computeGhostRenderMetadata,
  computePromptHistoryGhostSuggestion,
  computeSlashCommandGhostSuggestion,
  predictNextPromptHeuristic,
  predictNextPromptWithLocalLlm
} from "../src/tui/ghostSuggestions.ts"
import {
  createGlobalSearchModal,
  fuzzyScoreMatch,
  parseGlobalSearchQuery
} from "../src/tui/globalSearchModal.ts"
import {
  HistorySearchModalController,
  createHistorySearchModal,
  deduplicateHistoryRecords,
  formatHistoryModeBadge,
  formatRelativeTimestamp
} from "../src/tui/historySearchModal.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_DIR = path.resolve(HERE, "..")

function k(name: string, extra: Partial<ModalKeyInput> = {}): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false
  }
}

const SAMPLE_COMMANDS: ReadonlyArray<SlashCommandDescriptor> = [
  { name: "compact", argsHint: "[focus]", description: "Compact conversation history" },
  { name: "config", description: "Open settings modal", aliases: ["settings"] },
  { name: "context", description: "Inspect token budget breakdown" },
  { name: "diff", argsHint: "[scope]", description: "View workspace diffs" },
  { name: "doctor", description: "Run local environment diagnostics" }
]

const NOW_MS = Date.UTC(2026, 11, 16, 18, 0, 0)

const SAMPLE_HISTORY: ReadonlyArray<PromptHistoryRecord> = [
  {
    display: "!git status --short",
    timestamp: NOW_MS - 30_000,
    mode: "bash",
    project: "/repo",
    sessionId: "sess-1"
  },
  {
    display: "!pnpm --dir apps/psionic-code check",
    timestamp: NOW_MS - 5 * 60_000,
    mode: "bash",
    project: "/repo",
    sessionId: "sess-1"
  },
  {
    display: "!git status --short",
    timestamp: NOW_MS - 2 * 3600_000,
    mode: "bash",
    project: "/repo",
    sessionId: "sess-0"
  },
  {
    display: "Refactor the parser to handle nested generics cleanly",
    timestamp: NOW_MS - 90 * 60_000,
    mode: "prompt",
    project: "/repo",
    sessionId: "sess-1"
  },
  {
    display: "/compact preserve edited files",
    timestamp: NOW_MS - 26 * 3600_000,
    mode: "command",
    project: "/repo",
    sessionId: "sess-0"
  },
  {
    display: "Refactor the parser to handle nested generics cleanly",
    timestamp: NOW_MS - 3 * 86400_000,
    mode: "prompt",
    project: "/repo",
    sessionId: "sess-old"
  }
]

describe("Wave 3G — Ghost Text Suggestions (`src/tui/ghostSuggestions.ts`)", () => {
  it("computes mid-input /command prefix ghost text and progressive arg hints with dim metadata", () => {
    const match = computeSlashCommandGhostSuggestion("/comp", 5, SAMPLE_COMMANDS, {
      theme: PSIONIC_DARK_THEME,
      maxWidth: 40
    })
    expect(match).toBeDefined()
    expect(match?.source).toBe("slash-command")
    expect(match?.suffix).toBe("act")
    expect(match?.fullText).toBe("/compact")
    expect(match?.renderMeta.dimColor).toBe(PSIONIC_DARK_THEME.text.subtle)
    expect(match?.renderMeta.columnOffset).toBe(5)
    expect(match?.renderMeta.truncated).toBe(false)

    // Cursor not at EOL invalidates ghost text
    expect(computeSlashCommandGhostSuggestion("/comp", 2, SAMPLE_COMMANDS)).toBeUndefined()

    // Alias matching works when primary name does not match
    const aliasMatch = computeSlashCommandGhostSuggestion("/sett", 5, SAMPLE_COMMANDS)
    expect(aliasMatch?.fullText).toBe("/settings")
    expect(aliasMatch?.suffix).toBe("ings")

    // Exact command + space yields non-inserting arg-hint preview
    const argHint = computeSlashCommandGhostSuggestion("/compact ", 9, SAMPLE_COMMANDS)
    expect(argHint?.isArgHintPreview).toBe(true)
    expect(argHint?.suffix).toBe("[focus]")
  })

  it("computes !bash history and prompt history ghost suggestions prioritizing session/recency", () => {
    const bashGhost = computeBashHistoryGhostSuggestion("!git st", 7, SAMPLE_HISTORY, {
      projectRoot: "/repo",
      sessionId: "sess-1"
    })
    expect(bashGhost).toBeDefined()
    expect(bashGhost?.source).toBe("bash-history")
    expect(bashGhost?.suffix).toBe("atus --short")
    expect(bashGhost?.fullText).toBe("!git status --short")

    const promptGhost = computePromptHistoryGhostSuggestion("Refac", 5, SAMPLE_HISTORY, {
      projectRoot: "/repo",
      sessionId: "sess-1"
    })
    expect(promptGhost?.source).toBe("prompt-history")
    expect(promptGhost?.fullText).toBe("Refactor the parser to handle nested generics cleanly")
  })

  it("truncates wide ghost suffixes cleanly in render metadata", () => {
    const meta = computeGhostRenderMetadata("!pnpm ", "a-very-long-command-suffix-that-overflows", "bash-history", {
      maxWidth: 18
    })
    expect(meta.truncated).toBe(true)
    expect(meta.visibleSuffix.length).toBeLessThanOrEqual(12)
    expect(meta.visibleSuffix.endsWith("…")).toBe(true)
  })

  it("predicts contextual next prompts deterministically and supports local-LLM with loopback enforcement + offline fallback", async () => {
    const heuristic = predictNextPromptHeuristic({
      lastUserPrompt: "Update discovery.ts",
      lastAssistantResponse: "Updated skill discovery to add hot-reload.",
      editedFiles: ["src/skills/discovery.ts"],
      toolNames: ["edit"]
    })
    expect(heuristic).toContain("test")

    // Local LLM success via injectable caller verifies 0-retry BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
    let observedRetries: number | undefined
    const llmRes = await predictNextPromptWithLocalLlm(
      {
        lastUserPrompt: "Fix type error",
        lastAssistantResponse: "Fixed the return type in discovery.ts.",
        editedFiles: ["src/skills/discovery.ts"]
      },
      {
        callLocalLlm: async ({ retryOptions }) => {
          observedRetries = retryOptions.maxRetries
          return "Run the w3g vitest suite now"
        }
      }
    )
    expect(observedRetries).toBe(BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS.maxRetries)
    expect(llmRes.strategy).toBe("llm")
    expect(llmRes.suggestion).toBe("Run the w3g vitest suite now")

    // Offline failure falls back gracefully to deterministic heuristic
    const fallbackRes = await predictNextPromptWithLocalLlm(
      {
        lastUserPrompt: "Edit handler",
        lastAssistantResponse: "Edited handler.ts.",
        editedFiles: ["src/handler.ts"]
      },
      {
        callLocalLlm: async () => {
          throw new Error("ECONNREFUSED 127.0.0.1:8093")
        }
      }
    )
    expect(fallbackRes.strategy).toBe("heuristic-fallback")
    expect(fallbackRes.suggestion).toBeDefined()
    expect(fallbackRes.error).toContain("ECONNREFUSED")
  })

  it.skipIf(isCloudFeatureEnabled())(
    "rejects non-loopback endpoints fail-closed in local profile",
    async () => {
      // Remote non-loopback endpoint fails closed immediately
      const remoteEndpoint: ChatEndpoint = {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "https://example.invalid/v1",
        model: "local/pq4a"
      }
      await expect(
        predictNextPromptWithLocalLlm(
          { lastUserPrompt: "hi", lastAssistantResponse: "hello" },
          { endpoint: remoteEndpoint }
        )
      ).rejects.toThrow()
    }
  )

  it("handles Tab/Right acceptance, revision invalidation, and DoubleEscClearGuard cleanly", async () => {
    const controller = new GhostSuggestionController({
      commands: SAMPLE_COMMANDS,
      getHistoryRecords: () => SAMPLE_HISTORY,
      submitNextPromptOnEnter: true,
      projectRoot: "/repo",
      sessionId: "sess-1"
    })

    // Post-turn next-prompt suggestion on empty composer
    await controller.requestNextPrompt(
      {
        lastUserPrompt: "Add ghost text",
        lastAssistantResponse: "Added ghostSuggestions.ts",
        editedFiles: ["src/tui/ghostSuggestions.ts"]
      },
      {
        callLocalLlm: async () => "Write unit tests for ghostSuggestions"
      }
    )
    expect(controller.getState().source).toBe("next-prompt")
    expect(controller.getState().active?.fullText).toBe("Write unit tests for ghostSuggestions")

    // Accept with Tab
    const accepted = controller.accept("tab", "", 0)
    expect(accepted.accepted).toBe(true)
    if (accepted.accepted) {
      expect(accepted.nextText).toBe("Write unit tests for ghostSuggestions")
      expect(accepted.submitImmediately).toBe(false)
    }
    expect(controller.getState().active).toBeUndefined()

    // Mid-input slash command ghost accepted with Right arrow
    controller.updateInput("/doc", 4)
    expect(controller.getState().active?.fullText).toBe("/doctor")
    const rightAccept = controller.accept("right", "/doc", 4)
    expect(rightAccept.accepted).toBe(true)
    if (rightAccept.accepted) {
      expect(rightAccept.nextText).toBe("/doctor")
    }

    // Arg hint preview is NOT accepted verbatim
    controller.updateInput("/compact ", 9)
    expect(controller.getState().active?.isArgHintPreview).toBe(true)
    expect(controller.accept("tab", "/compact ", 9).accepted).toBe(false)

    // Invalidation clears active ghost text cleanly
    controller.updateInput("!pnpm", 5)
    expect(controller.getState().source).toBe("bash-history")
    controller.invalidate("escape")
    expect(controller.getState().active).toBeUndefined()
    expect(controller.getState().lastInvalidationReason).toBe("escape")

    // Double-Esc clear guard
    const guard = new DoubleEscClearGuard(500)
    expect(guard.handleEscape("draft prompt", 1000).action).toBe("arm")
    const cleared = guard.handleEscape("draft prompt", 1300)
    expect(cleared.action).toBe("clear")
    expect(cleared.savedDraft).toBe("draft prompt")
    controller.dispose()
  })
})

describe("Wave 3G — Unified `GlobalSearchModal` Palette (`src/tui/globalSearchModal.ts`)", () => {
  it("scores fuzzy subsequence matches with boundary & prefix preference", () => {
    const exact = fuzzyScoreMatch("diff", "diff")
    const prefix = fuzzyScoreMatch("diff", "diffModal.ts")
    const subseq = fuzzyScoreMatch("dm", "diffModal.ts")
    const miss = fuzzyScoreMatch("xyz", "diffModal.ts")

    expect(exact.matched).toBe(true)
    expect(prefix.matched).toBe(true)
    expect(subseq.matched).toBe(true)
    expect(miss.matched).toBe(false)
    expect(exact.score).toBeGreaterThan(prefix.score)
    expect(prefix.score).toBeGreaterThan(subseq.score)
    expect(subseq.matchedIndices).toEqual([0, 4])
  })

  it("filters across commands, files, sessions, skills, and MCP prompts with category tabs, prefixes, preview, and modal-stack dispatch", () => {
    const selectedItems: Array<string> = []
    const modal = createGlobalSearchModal({
      commands: SAMPLE_COMMANDS,
      files: ["src/tui/ghostSuggestions.ts", "src/tui/globalSearchModal.ts", "src/skills/discovery.ts"],
      sessions: [
        { id: "s-100", title: "Fix compaction restoration", branch: "main", turnCount: 14 },
        { id: "s-101", title: "Add bundled skills", branch: "feat/skills", turnCount: 6 }
      ],
      skills: [
        {
          name: "verify",
          description: "Run build and test verification",
          skillPath: "<bundled>:verify/SKILL.md",
          scope: "global",
          source: "bundled",
          sourceDir: "<bundled>"
        }
      ],
      mcpPrompts: [
        {
          server: "github",
          name: "triage-issue",
          description: "Summarize and label an issue",
          arguments: [{ name: "number", required: true }]
        }
      ],
      onSelect: (item) => selectedItems.push(item.id)
    })

    const stack = createModalStackController()
    stack.push(modal.toOverlayDescriptor())
    expect(stack.isOpen()).toBe(true)
    expect(modal.getTabbedFrame().tabs).toHaveLength(6)

    // Power-user prefix `@` scopes search to workspace files
    expect(parseGlobalSearchQuery("@ghost", "all")).toEqual({
      effectiveCategory: "files",
      effectiveQuery: "ghost"
    })

    for (const ch of "@ghost") {
      stack.dispatchKey(k(ch))
    }
    expect(modal.getState().matches).toHaveLength(1)
    expect(modal.getSelectedMatch()?.item.category).toBe("files")
    expect(modal.getState().previewContent).toContain("src/tui/ghostSuggestions.ts")

    // Clear with Ctrl+U and switch category tabs via Tab
    stack.dispatchKey(k("u", { ctrl: true }))
    expect(modal.getState().query).toBe("")
    stack.dispatchKey(k("tab")) // commands
    expect(modal.getState().activeTabId).toBe("commands")
    stack.dispatchKey(k("tab")) // files
    stack.dispatchKey(k("tab")) // sessions
    stack.dispatchKey(k("tab")) // skills
    stack.dispatchKey(k("tab")) // mcp
    expect(modal.getState().activeTabId).toBe("mcp")
    expect(modal.getState().matches).toHaveLength(1)
    expect(modal.getSelectedMatch()?.item.id).toBe("mcp:github:triage-issue")

    // Enter selects and closes cleanly through modal stack
    const outcome = stack.dispatchKey(k("return"))
    expect(outcome.handled && outcome.close).toBe(true)
    expect(selectedItems).toEqual(["mcp:github:triage-issue"])
    expect(stack.isOpen()).toBe(false)
  })
})

describe("Wave 3G — Fuzzy `HistorySearchModal` (`src/tui/historySearchModal.ts`)", () => {
  it("deduplicates entries newest-first, formats relative timestamps and mode badges", () => {
    const deduped = deduplicateHistoryRecords(SAMPLE_HISTORY)
    expect(deduped).toHaveLength(4)

    const gitStatus = deduped.find((e) => e.display === "!git status --short")
    expect(gitStatus?.occurrenceCount).toBe(2)
    expect(gitStatus?.timestamp).toBe(NOW_MS - 30_000)
    expect(gitStatus?.mode).toBe("bash")

    expect(formatHistoryModeBadge("prompt")).toBe("prompt")
    expect(formatHistoryModeBadge("bash")).toBe("!bash")
    expect(formatHistoryModeBadge("command")).toBe("/cmd")

    expect(formatRelativeTimestamp(NOW_MS - 10_000, NOW_MS)).toBe("just now")
    expect(formatRelativeTimestamp(NOW_MS - 5 * 60_000, NOW_MS)).toBe("5m ago")
    expect(formatRelativeTimestamp(NOW_MS - 3 * 3600_000, NOW_MS)).toBe("3h ago")
    expect(formatRelativeTimestamp(NOW_MS - 26 * 3600_000, NOW_MS)).toBe("yesterday")
    expect(formatRelativeTimestamp(NOW_MS - 4 * 86400_000, NOW_MS)).toBe("4d ago")
    expect(formatRelativeTimestamp(5, NOW_MS)).toBe("earlier")
  })

  it("supports fuzzy filtering, mode tabs, Ctrl+R cycling, and Enter/Tab accept-for-edit", () => {
    const modal = createHistorySearchModal({
      records: SAMPLE_HISTORY,
      now: () => NOW_MS
    })

    // Shift+Tab cycles mode filter tabs (`all` -> `prompt` -> `bash`)
    modal.handleKey(k("tab", { shift: true }))
    expect(modal.getState().activeTabId).toBe("prompt")
    expect(modal.getState().matches).toHaveLength(1)

    modal.handleKey(k("tab", { shift: true }))
    expect(modal.getState().activeTabId).toBe("bash")
    expect(modal.getState().matches).toHaveLength(2)
    expect(modal.getState().matches[0]?.modeBadge).toBe("!bash")
    expect(modal.getState().matches[0]?.relativeTime).toBe("just now")

    // Ctrl+R cycles selection to next bash entry
    modal.handleKey(k("r", { ctrl: true }))
    expect(modal.getSelectedMatch()?.entry.display).toBe("!pnpm --dir apps/psionic-code check")

    // Tab accepts for edit
    const tabRes = modal.handleKey(k("tab"))
    expect(tabRes.handled && tabRes.close).toBe(true)
    if (tabRes.handled && tabRes.close) {
      expect(tabRes.result).toMatchObject({
        action: "accept",
        acceptMode: "edit",
        trigger: "tab",
        text: "!pnpm --dir apps/psionic-code check"
      })
    }

    // Enter also accepts for edit by default when fuzzy searching
    const modal2 = new HistorySearchModalController({
      records: SAMPLE_HISTORY,
      now: () => NOW_MS
    })
    for (const ch of "generics") {
      modal2.handleKey(k(ch))
    }
    expect(modal2.getState().matches).toHaveLength(1)
    const enterRes = modal2.handleKey(k("return"))
    expect(enterRes.handled && enterRes.close).toBe(true)
    if (enterRes.handled && enterRes.close) {
      expect(enterRes.result).toMatchObject({
        action: "accept",
        acceptMode: "edit",
        trigger: "enter",
        text: "Refactor the parser to handle nested generics cleanly"
      })
    }
  })

  it("contains zero v0.2 forbidden cloud/BYOK/tbench literals across all Wave 3G source files", () => {
    const ownedFiles = [
      "src/tui/ghostSuggestions.ts",
      "src/tui/globalSearchModal.ts",
      "src/tui/historySearchModal.ts",
      "src/memory/extraction.ts",
      "src/memory/consolidation.ts",
      "src/skills/discovery.ts",
      "src/skills/bundled/index.ts",
      "src/skills/bundled/verify.ts",
      "src/skills/bundled/simplify.ts",
      "src/skills/bundled/debug.ts",
      "src/skills/bundled/batch.ts",
      "src/skills/bundled/loop.ts"
    ]
    for (const rel of ownedFiles) {
      const content = fs.readFileSync(path.join(PKG_DIR, rel), "utf8").toLowerCase()
      for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
        expect(content, `${rel} must not contain forbidden literal '${forbidden}'`).not.toContain(
          forbidden.toLowerCase()
        )
      }
    }
  })
})
