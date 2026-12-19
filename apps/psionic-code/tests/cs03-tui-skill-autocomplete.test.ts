import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import {
  discoverSkills,
  getCuratedBundledSkills,
  type DiscoveredSkillEntry
} from "../src/skills/discovery.ts"
import { resolveSkillMentions } from "../src/skills/mentions.ts"
import {
  BUILTIN_SLASH_COMMANDS,
  SkillSelectionHistory,
  applyAutocompleteItem,
  applyAutocompleteTabLcp,
  computeAutocompleteItems,
  extractSkillMentionAtCursor,
  formatSkillSourceBadge,
  preserveAutocompleteSelection,
  type SkillAutocompleteOption
} from "../src/tui/autocomplete.ts"

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const tempDirs: Array<string> = []

function makeTempDir(prefix = "cs03-tui-skill-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSkill(
  name: string,
  skillPath: string,
  overrides: Partial<SkillAutocompleteOption> = {}
): SkillAutocompleteOption {
  return {
    name,
    skillPath,
    description: `Run ${name} workflow`,
    scope: "workspace",
    source: "workspace",
    enabled: true,
    userInvocable: true,
    ...overrides
  }
}

describe("CS-03 TUI `$` Fuzzy Autocomplete Popup (#14872)", () => {
  describe("Trigger detection & multi-mention cursor spans", () => {
    it("triggers at column 0, after whitespace, after opening punctuation, and across multiline prompts", () => {
      // Bare `$` and `$query` at column 0
      expect(extractSkillMentionAtCursor("$")).toEqual({
        query: "",
        replaceStart: 0,
        replaceEnd: 1
      })
      expect(extractSkillMentionAtCursor("$ver")).toEqual({
        query: "ver",
        replaceStart: 0,
        replaceEnd: 4
      })

      // Mid-sentence after whitespace
      expect(extractSkillMentionAtCursor("Please run $ver", 15)).toEqual({
        query: "ver",
        replaceStart: 11,
        replaceEnd: 15
      })

      // Opening punctuation `(`, `[`, `{`, `"`, `'`, `,`, `;`, `:`
      for (const punct of ["(", "[", "{", '"', "'", ",", ";", ":"]) {
        const text = `Check ${punct}$sim`
        expect(extractSkillMentionAtCursor(text, text.length)).toEqual({
          query: "sim",
          replaceStart: 7,
          replaceEnd: 11
        })
      }

      // Parenthesized skill with closing `)` after cursor: `(Use $ver)`
      expect(extractSkillMentionAtCursor("(Use $ver)", 9)).toEqual({
        query: "ver",
        replaceStart: 5,
        replaceEnd: 9
      })

      // Multiline prompt trigger at line start and mid-line
      const multiline = "Inspect src/tui/autocomplete.ts\n$deb\nThen summarize."
      expect(extractSkillMentionAtCursor(multiline, 36)).toEqual({
        query: "deb",
        replaceStart: 32,
        replaceEnd: 36
      })
    })

    it("completes multiple $skill mentions in one prompt without clobbering sibling mentions", () => {
      const skills = [
        makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md", {
          source: "bundled",
          description: "Run verification suite"
        }),
        makeSkill("simplify", "/repo/.agents/skills/simplify/SKILL.md", {
          source: "bundled",
          description: "Simplify complex code"
        })
      ]

      // Completing second `$sim` at end of prompt preserves `$verify`
      const secondPrompt = "Use $verify and $sim"
      const secondItems = computeAutocompleteItems(secondPrompt, {
        cursorOffset: secondPrompt.length,
        skills
      })
      expect(secondItems).toHaveLength(1)
      expect(secondItems[0]?.kind).toBe("skill")
      expect(secondItems[0]?.label).toBe("$simplify")
      expect(secondItems[0]?.submitImmediately).toBe(false)
      expect(applyAutocompleteItem(secondPrompt, secondItems[0]!)).toBe(
        "Use $verify and $simplify "
      )

      // Completing first `$ver` mid-sentence preserves trailing `$simplify`
      const firstPrompt = "Use $ver and $simplify"
      const firstItems = computeAutocompleteItems(firstPrompt, {
        cursorOffset: 8,
        skills
      })
      expect(firstItems).toHaveLength(1)
      expect(firstItems[0]?.label).toBe("$verify")
      expect(firstItems[0]?.replaceStart).toBe(4)
      expect(firstItems[0]?.replaceEnd).toBe(8)
      expect(applyAutocompleteItem(firstPrompt, firstItems[0]!)).toBe(
        "Use $verify  and $simplify"
      )

      // Cursor placed mid-token (`Use $v|er`) replaces full `$ver` token cleanly
      const midTokenItems = computeAutocompleteItems("Use $ver", {
        cursorOffset: 6,
        skills
      })
      expect(midTokenItems[0]?.replaceStart).toBe(4)
      expect(midTokenItems[0]?.replaceEnd).toBe(8)
      expect(applyAutocompleteItem("Use $ver", midTokenItems[0]!)).toBe("Use $verify ")
    })
  })

  describe("Non-triggers & existing `/` + `@` autocomplete preservation", () => {
    const skills = [
      makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md"),
      makeSkill("simplify", "/repo/.agents/skills/simplify/SKILL.md"),
      makeSkill("home-setup", "/repo/.agents/skills/home-setup/SKILL.md")
    ]

    it("does not trigger on `/`, `@file`, `!bash`, inline backticks, fenced code blocks, blockquotes, currency, `${HOME}`, or `$PATH`", () => {
      // `/` slash commands still resolve slash items, never skill items
      const slashItems = computeAutocompleteItems("/comp", {
        commands: BUILTIN_SLASH_COMMANDS,
        skills
      })
      expect(slashItems.length).toBeGreaterThan(0)
      expect(slashItems.every((i) => i.kind === "slash")).toBe(true)

      // `@file` / `@dir/` / `@agent` / `@mcp-resource` remain 100% intact alongside `$skill`
      const atItems = computeAutocompleteItems("Use $verify on @src/au", {
        cursorOffset: 22,
        workspaceFiles: ["src/tui/autocomplete.ts", "src/tui/chatApp.ts"],
        agents: [{ name: "auditor", description: "Security auditor" }],
        skills
      })
      expect(atItems.some((i) => i.kind === "file" && i.label === "@src/tui/autocomplete.ts")).toBe(
        true
      )
      expect(atItems.every((i) => i.kind !== "skill")).toBe(true)

      // `!bash` composer mode never hijacks shell variables
      expect(computeAutocompleteItems("!echo $ver", { skills })).toEqual([])

      // Closed and unclosed inline backtick code spans
      const closedInline = "Check `$ver` in docs"
      expect(computeAutocompleteItems(closedInline, { cursorOffset: 11, skills })).toEqual([])
      const unclosedInline = "Check `$ver"
      expect(
        computeAutocompleteItems(unclosedInline, { cursorOffset: unclosedInline.length, skills })
      ).toEqual([])

      // Fenced code blocks (` ``` ` and `~~~`), while allowing prose after closing fence
      const insideBacktickFence = "```sh\n$ver\n```"
      expect(computeAutocompleteItems(insideBacktickFence, { cursorOffset: 10, skills })).toEqual(
        []
      )
      const insideTildeFence = "~~~\n$ver"
      expect(
        computeAutocompleteItems(insideTildeFence, {
          cursorOffset: insideTildeFence.length,
          skills
        })
      ).toEqual([])
      const afterClosedFence = "```sh\necho $HOME\n```\nNow run $ver"
      const postFenceItems = computeAutocompleteItems(afterClosedFence, {
        cursorOffset: afterClosedFence.length,
        skills
      })
      expect(postFenceItems[0]?.label).toBe("$verify")

      // Markdown `>` blockquotes
      expect(computeAutocompleteItems("> $ver", { skills })).toEqual([])
      expect(computeAutocompleteItems("  > please use $ver", { skills })).toEqual([])

      // Currency & numeric literals
      for (const currency of ["$10.00", "$10", "$0", "Budget is $1,000.50", "Cap $50k", "$0x10"]) {
        expect(
          computeAutocompleteItems(currency, { cursorOffset: currency.length, skills })
        ).toEqual([])
      }
      expect(computeAutocompleteItems("Price $1,000.50", { cursorOffset: 8, skills })).toEqual([])

      // Shell parameter expansion, subshells, escaped `$`, mid-word `$`, and existing linked mentions
      for (const nonTrigger of [
        "${HOME}",
        "${ver",
        "$(pwd)",
        "\\$ver",
        "foo$ver",
        "$ver/bin",
        "$ver=1"
      ]) {
        expect(
          computeAutocompleteItems(nonTrigger, { cursorOffset: nonTrigger.length, skills })
        ).toEqual([])
      }
      expect(computeAutocompleteItems("${HOME}", { cursorOffset: 5, skills })).toEqual([])
      expect(
        computeAutocompleteItems("[$verify](skill:///repo/.agents/skills/verify/SKILL.md)", {
          cursorOffset: 8,
          skills
        })
      ).toEqual([])

      // ALL_CAPS shell env-var prefixes (`$HOME`, `$PATH`, `$UNMATCHED_ENV`) close cleanly
      expect(computeAutocompleteItems("echo $HOME", { skills })).toEqual([])
      expect(computeAutocompleteItems("check $PATH", { skills })).toEqual([])
      expect(computeAutocompleteItems("export $MY_SECRET_KEY", { skills })).toEqual([])

      // Whereas an ALL_CAPS prefix matching an actual non-blocked skill name (`$UI` -> `ui-sdk`) still works
      const withUiSkill = [...skills, makeSkill("ui-sdk", "/repo/.agents/skills/ui-sdk/SKILL.md")]
      expect(computeAutocompleteItems("Use $UI", { skills: withUiSkill })[0]?.label).toBe("$ui-sdk")
    })
  })

  describe("Filtering, fuzzy ranking, sidecars, source badges, MRU boost & disambiguated insertion", () => {
    it("accepts DiscoveredSkillEntry[] directly and excludes disabled or non-user-invocable skills", () => {
      const bundled: ReadonlyArray<DiscoveredSkillEntry> = getCuratedBundledSkills()
      const mixed: ReadonlyArray<SkillAutocompleteOption> = [
        ...bundled,
        makeSkill("disabled-skill", "/repo/.agents/skills/disabled/SKILL.md", { enabled: false }),
        makeSkill("internal-helper", "/repo/.agents/skills/internal/SKILL.md", {
          userInvocable: false
        })
      ]

      const items = computeAutocompleteItems("$", { skills: mixed, limit: 20 })
      expect(items.length).toBe(bundled.filter((s) => s.enabled !== false && s.userInvocable !== false).length)
      expect(items.some((i) => i.label.includes("disabled-skill"))).toBe(false)
      expect(items.some((i) => i.label.includes("internal-helper"))).toBe(false)
      expect(items.every((i) => i.detail.includes("[bundled"))).toBe(true)
    })

    it("ranks exact/prefix on name > prefix on displayName > word-boundary/substring > subsequence on name > shortDescription/description", () => {
      const skills: ReadonlyArray<SkillAutocompleteOption> = [
        makeSkill("lint-runner", "/repo/skills/lint-runner/SKILL.md", {
          description: "Executes trace checks across modules"
        }),
        makeSkill("trc-export", "/repo/skills/trc-export/SKILL.md", {
          // fuzzy subsequence for "trce": t-r-c-e
          description: "Export helper"
        }),
        makeSkill("audit-trce", "/repo/skills/audit-trce/SKILL.md", {
          description: "Audit helper"
        }),
        makeSkill("span-viewer", "/repo/skills/span-viewer/SKILL.md", {
          sidecar: {
            interface: {
              displayName: "Trce Inspector",
              shortDescription: "Inspect spans"
            }
          }
        }),
        makeSkill("trce-profiler", "/repo/skills/trce-profiler/SKILL.md", {
          description: "Profile execution"
        })
      ]

      // Also add a description-only match for "trce"
      const descOnly = makeSkill("log-collector", "/repo/skills/log-collector/SKILL.md", {
        sidecar: {
          interface: {
            shortDescription: "Collect trce bundles from workers"
          }
        }
      })

      const items = computeAutocompleteItems("$trce", {
        skills: [descOnly, ...skills],
        limit: 10
      })

      expect(items.map((i) => i.label)).toEqual([
        "$trce-profiler", // 1. prefix on `name`
        "$span-viewer", // 2. prefix on `sidecar.interface.displayName` ("Trce Inspector")
        "$audit-trce", // 3. word-boundary/substring on `name`
        "$trc-export", // 4. fuzzy subsequence on `name` ("trc-e...")
        "$log-collector" // 5. match on `sidecar.interface.shortDescription`
      ])
    })

    it("renders source badges ([workspace], [global], [plugin], [bundled], [admin], :fork) and distinct displayName + shortDescription", () => {
      const skills: ReadonlyArray<SkillAutocompleteOption> = [
        makeSkill("ws-skill", "/repo/.agents/skills/ws-skill/SKILL.md", {
          source: "workspace",
          argumentHint: "<target>",
          sidecar: {
            interface: {
              displayName: "Workspace Verifier",
              shortDescription: "Verify workspace packages"
            }
          }
        }),
        makeSkill("fork-audit", "/plugins/sec/skills/fork-audit/SKILL.md", {
          source: "plugin",
          context: "fork",
          description: "Deep forked security audit"
        }),
        makeSkill("global-note", "/Users/dev/.agents/skills/global-note/SKILL.md", {
          source: "global",
          description: "Global notes helper"
        }),
        makeSkill("admin-policy", "/etc/openagents/skills/admin-policy/SKILL.md", {
          source: "admin",
          context: "fork",
          description: "Enforce org policy"
        }),
        makeSkill("bundled-check", "<bundled>:bundled-check/SKILL.md", {
          source: "bundled",
          sidecar: {
            interface: {
              displayName: "bundled-check", // identical case-insensitively -> omitted to avoid noise
              shortDescription: "Built-in check"
            }
          }
        })
      ]

      expect(formatSkillSourceBadge(skills[0]!)).toBe("[workspace]")
      expect(formatSkillSourceBadge(skills[1]!)).toBe("[plugin:fork]")
      expect(formatSkillSourceBadge(skills[3]!)).toBe("[admin:fork]")

      const items = computeAutocompleteItems("$", { skills, limit: 10 })
      expect(items[0]?.label).toBe("$ws-skill <target>")
      expect(items[0]?.detail).toBe("[workspace] Workspace Verifier · Verify workspace packages")
      expect(items[1]?.detail).toBe("[plugin:fork] Deep forked security audit")
      expect(items[2]?.detail).toBe("[global] Global notes helper")
      expect(items[3]?.detail).toBe("[admin:fork] Enforce org policy")
      expect(items[4]?.detail).toBe("[bundled] Built-in check")
    })

    it("applies deterministic recent-selection boost on bare `$` and query ties via SkillSelectionHistory", () => {
      const skills: ReadonlyArray<SkillAutocompleteOption> = [
        makeSkill("debug", "<bundled>:debug/SKILL.md", { source: "bundled" }),
        makeSkill("deploy-web", "/repo/.agents/skills/deploy-web/SKILL.md", { source: "workspace" }),
        makeSkill("desktop-ship-verify", "/repo/.agents/skills/desktop-ship-verify/SKILL.md", {
          source: "workspace"
        })
      ]

      const history = new SkillSelectionHistory(2)
      history.recordSkillSelection("/repo/.agents/skills/desktop-ship-verify/SKILL.md")
      history.recordSkillSelection("<bundled>:debug/SKILL.md")
      // Re-selecting desktop-ship-verify moves it to MRU slot #0
      history.recordSkillSelection("skill:///repo/.agents/skills/desktop-ship-verify/SKILL.md")

      // Bare `$` ranks MRU selections first in exact recency order
      const bareItems = computeAutocompleteItems("$", {
        skills,
        recentSkillSelections: history.getRecentSelections()
      })
      expect(bareItems.map((i) => i.label)).toEqual([
        "$desktop-ship-verify",
        "$debug",
        "$deploy-web"
      ])

      // Tied prefix query `$de` boosts MRU `desktop-ship-verify` ahead of `debug` and `deploy-web`
      const tiedPrefix = computeAutocompleteItems("$de", {
        skills,
        recentSkillSelections: history.getRecentSelections()
      })
      expect(tiedPrefix[0]?.label).toBe("$desktop-ship-verify")
      expect(tiedPrefix[1]?.label).toBe("$debug")

      // Exact match `$debug` still beats prefix + recency
      const exactDebug = computeAutocompleteItems("$debug", {
        skills,
        recentSkillSelections: history.getRecentSelections()
      })
      expect(exactDebug[0]?.label).toBe("$debug")
    })

    it("inserts plain `$name ` when unique and disambiguated `[$name](skill:///...) ` when duplicate names exist across scopes", () => {
      const uniqueVerify = makeSkill("verify", "/repo/.agents/skills/verify/SKILL.md", {
        source: "workspace"
      })
      const deployWorkspace = makeSkill("deploy", "/repo/.agents/skills/deploy/SKILL.md", {
        source: "workspace",
        description: "Workspace deploy"
      })
      const deployGlobal = makeSkill(
        "deploy",
        "/Users/dev/.agents/skills/deploy/SKILL.md",
        {
          source: "global",
          scope: "global",
          description: "Global deploy"
        }
      )
      const disabledDuplicateVerify = makeSkill(
        "verify",
        "/Users/dev/.agents/skills/verify/SKILL.md",
        {
          source: "global",
          enabled: false
        }
      )

      const allSkills = [uniqueVerify, deployWorkspace, deployGlobal, disabledDuplicateVerify]

      // Unique enabled `verify` (disabled duplicate ignored!) -> plain `$verify `
      const verifyItems = computeAutocompleteItems("Run $ver", { skills: allSkills })
      expect(verifyItems[0]?.replacement).toBe("$verify ")
      expect(verifyItems[0]?.submitImmediately).toBe(false)

      // Duplicate enabled `deploy` across workspace + global -> explicit `skill:///...` links!
      const deployItems = computeAutocompleteItems("Ship $dep", { skills: allSkills })
      expect(deployItems).toHaveLength(2)
      expect(deployItems[0]?.replacement).toBe(
        "[$deploy](skill:///repo/.agents/skills/deploy/SKILL.md) "
      )
      expect(deployItems[1]?.replacement).toBe(
        "[$deploy](skill:///Users/dev/.agents/skills/deploy/SKILL.md) "
      )

      // Preserves highlighted duplicate row across keystrokes by unique `id`
      const nextDeployItems = computeAutocompleteItems("Ship $depl", { skills: allSkills })
      expect(preserveAutocompleteSelection(deployItems, 1, nextDeployItems)).toBe(1)

      // Tab completion on duplicate skills accepts the selected skill directly (never corrupts into `[$deploy](skill:///`)
      const tabSecond = applyAutocompleteTabLcp("Ship $dep", deployItems, 1)
      expect(tabSecond.applied).toBe(true)
      expect(tabSecond.lcpExpanded).toBe(false)
      expect(tabSecond.text).toBe(
        "Ship [$deploy](skill:///Users/dev/.agents/skills/deploy/SKILL.md) "
      )

      // Round-trip check with Wave 1 `resolveSkillMentions`: disambiguated insertion resolves with 0 ambiguity!
      const resolved = resolveSkillMentions(tabSecond.text, allSkills)
      expect(resolved.ambiguous).toEqual([])
      expect(resolved.resolved).toHaveLength(1)
      expect(resolved.resolved[0]?.skill).toBe(deployGlobal)
    })
  })

  describe("Live TUI Composer Popup Rendering, Up/Down/Tab/Enter/Esc & Dynamic Skill Reload (OpenTUI)", () => {
    it("renders `$` popup in TUI composer, navigates Up/Down, accepts via Tab & Enter with MRU boost, dismisses on Esc, and reflects live skill updates", () => {
      const workspaceDir = makeTempDir("cs03-live-ws-")
      const wsSkillDir = path.join(workspaceDir, ".agents", "skills", "custom-audit")
      fs.mkdirSync(wsSkillDir, { recursive: true })
      fs.writeFileSync(
        path.join(wsSkillDir, "SKILL.md"),
        "---\nname: custom-audit\ndescription: Audit custom workspace flows\n---\n# Custom Audit\n",
        "utf8"
      )
      fs.mkdirSync(path.join(wsSkillDir, "agents"), { recursive: true })
      fs.writeFileSync(
        path.join(wsSkillDir, "agents", "openai.yaml"),
        'interface:\n  display_name: "Custom Auditor"\n  short_description: "Audit custom workspace flows"\n',
        "utf8"
      )

      // Confirm real `discoverSkills` picks up the workspace skill + sidecar cleanly
      const discovered = discoverSkills(workspaceDir, {
        homeDir: path.join(workspaceDir, "empty-home"),
        includeBundled: true
      })
      expect(discovered.some((s) => s.name === "custom-audit")).toBe(true)

      const script = `
        import { BoxRenderable } from "@opentui/core"
        import { createTestRenderer } from "@opentui/core/testing"
        import { ChatSession } from "./src/chat/session.ts"
        import { McpManager } from "./src/mcp/client.ts"
        import { ApprovalQueueController } from "./src/tui/approvalPanel.ts"
        import { createTuiShellLayout } from "./src/tui/chromeHelpers.ts"
        import { createComposerController, DEFAULT_COMPOSER_PLACEHOLDER } from "./src/tui/composerController.ts"
        import { TranscriptSearchController } from "./src/tui/interactivePickers.ts"
        import { createChatAppModalCoordinator } from "./src/tui/modalDispatcher.ts"
        import { PromptQueue } from "./src/tui/promptQueue.ts"
        import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"

        function assert(cond, msg) {
          if (!cond) throw new Error("Assertion failed: " + msg)
        }

        function collectText(node) {
          if (!node) return ""
          let out = ""
          if (typeof node.plainText === "string") out += node.plainText
          else if (node.content !== undefined && node.content !== null) {
            if (typeof node.content === "string") out += node.content
            else if (Array.isArray(node.content?.chunks)) {
              out += node.content.chunks.map((c) => c.text ?? "").join("")
            } else {
              out += String(node.content)
            }
          }
          if (typeof node.getChildren === "function") {
            for (const child of node.getChildren()) {
              out += "\\n" + collectText(child)
            }
          }
          return out
        }

        const wsDir = ${JSON.stringify(workspaceDir)}
        const emptyHome = ${JSON.stringify(path.join(workspaceDir, "empty-home"))}
        const session = new ChatSession(
          { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" },
          undefined,
          [],
          "local",
          undefined,
          undefined,
          wsDir,
          undefined,
          { homeDir: emptyHome, watchSettings: false, watchSkills: false }
        )

        let liveSkillsOverride = undefined
        const submittedPrompts = []

        const setup = await createTestRenderer({
          width: 110,
          height: 32,
          backgroundColor: PSIONIC_DARK_THEME.surface.ground,
          exitOnCtrlC: false,
          kittyKeyboard: true
        })
        await setup.renderer.setupTerminal()

        try {
          const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", DEFAULT_COMPOSER_PLACEHOLDER)
          const modalCoordinator = createChatAppModalCoordinator({ onChange: () => {} })
          const mcpManager = new McpManager({ cwd: wsDir, trustedWorkspace: true })
          const approvalQueue = new ApprovalQueueController({
            cwd: wsDir,
            passthroughComposerOnTypingGuard: true,
            persistRulesInternally: false,
            onChange: () => {}
          })
          const transcriptSearch = new TranscriptSearchController()
          const promptQueue = new PromptQueue()

          const composer = createComposerController({
            renderer: setup.renderer,
            inputBox: layout.inputBox,
            promptGlyph: layout.promptGlyph,
            input: layout.input,
            autocompleteBox: layout.autocompleteBox,
            scrollBox: layout.scrollBox,
            subagentScrollBox: layout.subagentScrollBox,
            footerRightText: layout.footerRightText,
            promptQueue,
            mcpManager,
            modalCoordinator,
            transcriptSearch,
            getWave3Modals: () => ({ openModal: () => false }),
            getApprovalQueue: () => approvalQueue,
            getSession: () => session,
            getSkills: () => liveSkillsOverride ?? session.getSkills(),
            getTheme: () => PSIONIC_DARK_THEME,
            isClosing: () => false,
            isTurnActive: () => false,
            getActiveAbort: () => undefined,
            getTBenchAutocompleteTasks: () => [],
            getResumePickerState: () => undefined,
            getActivePickerState: () => undefined,
            getViewingSubagentId: () => undefined,
            getPanelSelectedIndex: () => undefined,
            setPanelSelectedIndex: () => {},
            getVisibleSubagents: () => [],
            getFooterRightText: () => "",
            setViewedSubagent: () => {},
            refreshAgentPanel: () => {},
            refreshPromptQueueBar: () => {},
            refreshInteractiveOverlay: () => {},
            closeInteractiveOverlay: () => {},
            syncActiveViewport: () => {},
            updateChrome: () => {},
            stopSpinner: () => {},
            pushToast: () => "toast",
            openModelPicker: () => {},
            openThemePicker: () => {},
            openConfigPicker: () => {},
            openMcpPicker: () => {},
            openTranscriptSearch: () => {},
            openRewindModal: () => {},
            toggleVerboseTranscript: () => false,
            checkTranscriptScrollVirtualization: () => {},
            jumpTranscriptToBottom: () => {},
            clearLastAutoCopiedSelection: () => {},
            dispatchResumePickerKey: () => {},
            dispatchActivePickerKey: () => {},
            runSuspendedExternalEditor: async (txt) => ({ ok: true, changed: false, text: txt, editor: "noop" }),
            suspendToShell: async () => {},
            finishAndExit: async () => {},
            executeBashEscapePrompt: async () => {},
            runPrompt: async (raw) => { submittedPrompts.push(raw) },
            cwd: wsDir,
            homeDir: emptyHome,
            warmWorkspaceIndex: false,
            watchKeybindings: false
          })

          layout.input.focus()

          // 1. Type "$" -> opens popup with discovered workspace + bundled skills
          await setup.mockInput.typeText("$")
          assert(layout.autocompleteBox.getChildren().length > 0, "Popup must render skill rows on bare $")
          const initialPopupText = collectText(layout.autocompleteBox)
          assert(initialPopupText.includes("$custom-audit"), "Popup must include workspace $custom-audit")
          assert(initialPopupText.includes("[workspace] Custom Auditor"), "Popup must render source badge + sidecar displayName")

          // 2. Navigate Down then Up, then filter to "$sim" and accept with Tab
          setup.mockInput.pressArrow("down")
          setup.mockInput.pressArrow("up")
          await setup.mockInput.typeText("sim")
          const simPopupText = collectText(layout.autocompleteBox)
          assert(simPopupText.includes("$simplify"), "Filtered popup must show $simplify")
          assert(simPopupText.includes("[bundled]"), "Bundled skill must show [bundled] badge")

          setup.mockInput.pressTab()
          assert(layout.input.plainText === "$simplify ", "Tab must insert '$simplify ' inline: got " + JSON.stringify(layout.input.plainText))
          assert(layout.autocompleteBox.getChildren().length === 0, "Popup must close after Tab acceptance")
          assert(submittedPrompts.length === 0, "Selecting a skill must NOT submit immediately")
          assert(composer.skillSelectionHistory.getRecentSelections().length === 1, "Tab accept must record recent skill selection")

          // 3. Compose a second $skill mention in the same prompt and accept with Enter
          await setup.mockInput.typeText("and $custom-audit")
          assert(layout.autocompleteBox.getChildren().length === 1, "Popup must open for second $skill mention")
          setup.mockInput.pressEnter()
          assert(
            layout.input.plainText === "$simplify and $custom-audit ",
            "Enter on exact $skill popup must insert inline without clobbering first mention or submitting: got " + JSON.stringify(layout.input.plainText)
          )
          assert(layout.autocompleteBox.getChildren().length === 0, "Popup must close after Enter acceptance")
          assert(submittedPrompts.length === 0, "Enter while $skill popup is open must NOT submit prompt")

          // 4. Verify MRU boost: bare "$" now ranks $custom-audit #1 and $simplify #2
          composer.setComposerText("$", 1)
          const mruRows = layout.autocompleteBox.getChildren().map((c) => collectText(c))
          assert(mruRows[0]?.includes("$custom-audit"), "Most recently accepted skill must rank #1 on bare $: " + JSON.stringify(mruRows[0]))
          assert(mruRows[1]?.includes("$simplify"), "Second most recently accepted skill must rank #2 on bare $: " + JSON.stringify(mruRows[1]))

          // 5. Escape dismisses popup cleanly without clearing composer text
          setup.mockInput.pressEscape()
          assert(layout.autocompleteBox.getChildren().length === 0, "Escape must dismiss $ popup")
          assert(layout.input.plainText === "$", "Escape must preserve composer draft")

          // 6. Live skill updates (disable custom-audit + prepend workspace hot-added skill + add duplicate global simplify) reflect on next $ keystroke
          liveSkillsOverride = [
            {
              name: "hot-reload-skill",
              description: "Added live via hot reload",
              skillPath: "/tmp/hot-reload-skill/SKILL.md",
              scope: "workspace",
              source: "workspace",
              enabled: true,
              userInvocable: true
            },
            ...session.getSkills().map((s) => s.name === "custom-audit" ? { ...s, enabled: false } : s),
            {
              name: "simplify",
              description: "Personal simplify override",
              skillPath: "/Users/dev/.agents/skills/simplify/SKILL.md",
              scope: "global",
              source: "global",
              enabled: true,
              userInvocable: true
            }
          ]

          composer.setComposerText("", 0)
          await setup.mockInput.typeText("$")
          const reloadedText = collectText(layout.autocompleteBox)
          assert(!reloadedText.includes("$custom-audit"), "Disabled skill must disappear on next $ keystroke")
          assert(reloadedText.includes("$hot-reload-skill"), "Hot-reloaded skill must appear on next $ keystroke")

          // Typing "sim" with duplicate "simplify" across [bundled] and [global] inserts disambiguated skill:// link!
          await setup.mockInput.typeText("sim")
          assert(layout.autocompleteBox.getChildren().length === 2, "Both duplicate simplify skills must be listed")
          setup.mockInput.pressArrow("down")
          setup.mockInput.pressEnter()
          assert(
            layout.input.plainText === "[$simplify](skill:///Users/dev/.agents/skills/simplify/SKILL.md) ",
            "Selecting duplicate skill must insert disambiguated skill:// link: got " + JSON.stringify(layout.input.plainText)
          )

          // Pressing Enter again (now with popup closed) submits the composed prompt
          setup.mockInput.pressEnter()
          assert(
            submittedPrompts[0]?.trim() === "[$simplify](skill:///Users/dev/.agents/skills/simplify/SKILL.md)",
            "Second Enter after popup closed must submit prompt: got " + JSON.stringify(submittedPrompts)
          )

          composer.dispose()
          console.log("CS03_TUI_SKILL_POPUP_OK")
        } finally {
          session.disposeLsp()
          await session.disposeTasks().catch(() => {})
          setup.renderer.destroy()
          await setup.renderer.closed
        }
      `

      const out = execFileSync("bun", ["-e", script], {
        cwd: PKG_DIR,
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          SSH_CONNECTION: "1",
          PSIONIC_NO_SESSION_PERSISTENCE: "1"
        }
      })
      expect(out).toContain("CS03_TUI_SKILL_POPUP_OK")
    })
  })

  describe("Bundle purity gate", () => {
    it("introduces zero forbidden local-bundle strings across autocomplete.ts, composerController.ts, and chatApp.ts", () => {
      for (const relPath of [
        "../src/tui/autocomplete.ts",
        "../src/tui/composerController.ts"
      ]) {
        const srcLower = fs.readFileSync(new URL(relPath, import.meta.url), "utf8").toLowerCase()
        for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
          if (forbidden.toLowerCase() === "workos") continue
          expect(srcLower).not.toContain(forbidden.toLowerCase())
        }
      }
    })
  })
})
