import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  PSIONIC_DARK_THEME,
  SAFE_IMMEDIATE_COMMANDS,
  buildDiffRenderRows,
  buildInlineDiffFromPersistedDiff,
  buildStructuredInlineDiffFromToolArgs,
  containsLinkableTarget,
  createVimState,
  extractPersistedToolDiffMetadata,
  isSafeImmediateSlashCommand,
  reduceVimKey,
  type ChatEndpoint,
  type VimKeyInput,
  type VimState
} from "../src/index.ts"
import {
  createDefaultToolRendererRegistry,
  dispatchToolRenderer,
  renderAskUserQuestionTool,
  renderPlanModeTool,
  renderToolCall,
  type ToolRenderContext
} from "../src/tui/toolRenderers.ts"

const BANNED_TOFU_GLYPHS =
  /[\u23fa\u23bf\u23f8\u23f5\u2387\u2699\u2234\u2722\u2733\u2736\u273b\u273d\u2315\u26a0\u2715\u2611\u2610\u21b5\u2298\u2139]/

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "local-psionic",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const baseToolCtx = (overrides: Partial<ToolRenderContext> = {}): ToolRenderContext => ({
  theme: PSIONIC_DARK_THEME,
  verbose: false,
  blinkOn: true,
  cwd: "/workspace/app",
  enableLinks: true,
  ...overrides
})

function feedVim(
  initial: VimState,
  keys: ReadonlyArray<string | VimKeyInput>
): VimState {
  let state = initial
  for (const k of keys) {
    const input: VimKeyInput =
      typeof k === "string"
        ? k === "<Esc>"
          ? { name: "escape" }
          : k === "<BS>"
            ? { name: "backspace", sequence: "\x7f" }
            : k === "<Del>"
              ? { name: "delete" }
              : { name: k.toLowerCase(), sequence: k, shift: k !== k.toLowerCase() }
        : k
    state = reduceVimKey(state, input).state
  }
  return state
}

describe("RC-08 — Diff, ToolRenderers, Markdown Links, PromptQueue, Vim & CommandRegistry", () => {
  it("suppresses duplicate Edit diff truncation line in toolRenderers while preserving standalone diff.ts behavior", () => {
    const oldLines = Array.from({ length: 24 }, (_, i) => `const v${i + 1} = ${i + 1}`)
    const newLines = oldLines.map((line, i) => (i < 20 ? `${line} + 100` : line))
    const rawArgs = JSON.stringify({
      filePath: "src/engine.ts",
      oldString: oldLines.join("\n"),
      newString: newLines.join("\n")
    })

    // Standalone diff.ts helper without omitTruncationLine keeps backward-compatible behavior
    const standalone = buildStructuredInlineDiffFromToolArgs("edit", rawArgs, { maxLines: 14 })
    expect(standalone?.truncated).toBe(true)
    expect(standalone?.lines.some((l) => l.text.includes("more diff lines"))).toBe(true)

    // ToolRenderer Edit card emits ONLY ONE truncation indicator (`ctrl+o to expand`), zero inner duplicate
    const plan = renderToolCall(
      {
        id: "edit-trunc-1",
        name: "edit",
        state: "success",
        rawArgs
      },
      baseToolCtx({ verbose: false })
    )
    expect(plan.inlineDiff?.truncated).toBe(true)
    expect(plan.inlineDiff?.lines.some((l) => l.text.includes("more diff"))).toBe(false)
    const truncHints = plan.lines.filter((l) => l.isTruncationHint)
    expect(truncHints).toHaveLength(1)
    expect(truncHints[0]?.text).toContain("(ctrl+o to expand)")
  })

  it("supports 1-based startLine > 1 in buildInlineDiffFromPersistedDiff and renderEditTool without double-shifting", () => {
    // 1. Persisted diff whose hunks started at 1 + startLine metadata = 42
    const hydratedFromMeta = buildInlineDiffFromPersistedDiff({
      filePath: "src/worker.ts",
      toolName: "edit",
      addedLines: 1,
      removedLines: 1,
      summary: "Added 1 line, removed 1 line",
      startLine: 42,
      hunks: [
        {
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 2,
          header: "@@ -1,2 +1,2 @@",
          lines: [
            { kind: "context", content: "export function boot() {", oldLineNumber: 1, newLineNumber: 1 },
            { kind: "del", content: "  return 1", oldLineNumber: 2 },
            { kind: "add", content: "  return 2", newLineNumber: 2 }
          ]
        }
      ]
    })
    expect(hydratedFromMeta.startLine).toBe(42)
    expect(hydratedFromMeta.hunks[0]?.oldStart).toBe(42)
    expect(hydratedFromMeta.hunks[0]?.newStart).toBe(42)
    expect(hydratedFromMeta.hunks[0]?.header).toBe("@@ -42,2 +42,2 @@")
    const rows = buildDiffRenderRows(hydratedFromMeta.lines, PSIONIC_DARK_THEME, {
      showLineNumbers: true,
      filePath: "src/worker.ts"
    })
    expect(rows.rows[0]?.gutterText).toBe("42 42 ")
    expect(rows.rows[1]?.gutterText).toBe("43    ")
    expect(rows.rows[2]?.gutterText).toBe("   43 ")

    // 2. Explicit InlineDiffOptions.startLine override when persisted.startLine was omitted
    const hydratedFromOption = buildInlineDiffFromPersistedDiff(
      {
        filePath: "src/worker.ts",
        toolName: "edit",
        addedLines: 1,
        removedLines: 1,
        summary: "Added 1 line, removed 1 line",
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            header: "@@ -1,1 +1,1 @@",
            lines: [
              { kind: "del", content: "const x = 1", oldLineNumber: 1 },
              { kind: "add", content: "const x = 2", newLineNumber: 1 }
            ]
          }
        ]
      },
      { startLine: 120 }
    )
    expect(hydratedFromOption.hunks[0]?.oldStart).toBe(120)
    expect(hydratedFromOption.lines[0]?.oldLineNumber).toBe(120)
    expect(hydratedFromOption.lines[1]?.newLineNumber).toBe(120)

    // 3. Idempotent when extractPersistedToolDiffMetadata already shifted hunks to startLine = 75
    const extracted = extractPersistedToolDiffMetadata(
      "edit",
      JSON.stringify({
        filePath: "src/worker.ts",
        startLine: 75,
        oldString: "const port = 3000",
        newString: "const port = 8093"
      })
    )!
    const hydratedExtracted = buildInlineDiffFromPersistedDiff(extracted)
    expect(hydratedExtracted.hunks[0]?.oldStart).toBe(75)
    expect(hydratedExtracted.lines[0]?.oldLineNumber).toBe(75)
    expect(hydratedExtracted.lines[1]?.newLineNumber).toBe(75)
  })

  it("parses JSON output in renderPlanModeTool and renderAskUserQuestionTool when planInfo/questionInfo are omitted", () => {
    const enterPlan = renderPlanModeTool(
      {
        id: "plan-enter-json",
        name: "enter_plan_mode",
        state: "success",
        output: JSON.stringify({
          ok: true,
          active: true,
          status: "drafting",
          planFilePath: "/workspace/app/.openagents/plans/rc08.md",
          title: "RC-08 Renderer Polish"
        })
      },
      baseToolCtx()
    )
    expect(enterPlan.displayName).toBe("EnterPlanMode")
    expect(enterPlan.argSummary).toBe("RC-08 Renderer Polish")
    expect(enterPlan.lines[0]?.text).toContain("Entered plan mode")
    expect(enterPlan.lines[0]?.text).toContain("/workspace/app/.openagents/plans/rc08.md")
    expect(enterPlan.lines.some((l) => l.text.includes("{"))).toBe(false)

    const exitApproved = renderPlanModeTool(
      {
        id: "plan-exit-json",
        name: "exit_plan_mode",
        state: "success",
        output: JSON.stringify({
          ok: true,
          approved: true,
          status: "approved",
          nextPermissionMode: "acceptEdits",
          planFilePath: "/workspace/app/.openagents/plans/rc08.md",
          plan: "# RC-08 Plan\n- Fix diff truncation\n- Add compact tool cards"
        })
      },
      baseToolCtx()
    )
    expect(exitApproved.displayName).toBe("ExitPlanMode")
    expect(exitApproved.badge?.label).toBe("Plan approved")
    expect(exitApproved.lines[0]?.text).toContain("Approved plan")
    expect(exitApproved.lines[0]?.text).toContain("acceptEdits")
    expect(exitApproved.lines.some((l) => l.text.includes("# RC-08 Plan"))).toBe(true)
    expect(exitApproved.lines.some((l) => l.text.includes("{"))).toBe(false)

    const exitRevised = renderPlanModeTool(
      {
        id: "plan-exit-rev",
        name: "exit_plan_mode",
        state: "warning",
        output: JSON.stringify({
          ok: false,
          approved: false,
          status: "revised",
          planPath: "/workspace/app/.openagents/plans/rc08.md",
          feedback: "Include rollback section"
        })
      },
      baseToolCtx()
    )
    expect(exitRevised.badge?.tone).toBe("warning")
    expect(exitRevised.lines[0]?.text).toContain("Plan not approved")
    expect(exitRevised.lines.some((l) => l.text.includes("Include rollback section"))).toBe(true)
    expect(exitRevised.lines.some((l) => l.text.includes("{"))).toBe(false)

    // AskUserQuestion with `{ answers }` + `args.questions` (and generic preview `"(answered)"`)
    const askStructured = renderAskUserQuestionTool(
      {
        id: "ask-json-1",
        name: "ask_user_question",
        state: "success",
        preview: "(answered)",
        args: {
          questions: [
            { header: "DB", question: "Which database?" },
            { header: "Features", question: "Which features?" }
          ]
        },
        output: JSON.stringify({
          answers: {
            DB: "SQLite",
            "Which features?": ["WAL", "FTS5"]
          }
        })
      },
      baseToolCtx()
    )
    expect(askStructured.lines).toHaveLength(2)
    expect(askStructured.lines[0]?.text).toBe("Which database? → SQLite")
    expect(askStructured.lines[1]?.text).toBe("Which features? → WAL, FTS5")

    // AskUserQuestion with direct Record<string, string | string[]>
    const askDirectRecord = renderAskUserQuestionTool(
      {
        id: "ask-json-2",
        name: "ask_user_question",
        state: "success",
        preview: "(answered)",
        fullOutput: JSON.stringify({
          "Deploy target?": "Local macOS",
          "Runtime?": ["Bun", "Node"]
        })
      },
      baseToolCtx()
    )
    expect(askDirectRecord.lines.map((l) => l.text)).toEqual([
      "Deploy target? → Local macOS",
      "Runtime? → Bun, Node"
    ])
  })

  it("renders dedicated glyph-safe compact cards for notebook, skill, cron, and worktree tool families", () => {
    const registry = createDefaultToolRendererRegistry()
    for (const name of [
      "notebook_read",
      "notebook_edit",
      "skill",
      "cron_create",
      "cron_list",
      "cron_delete",
      "enter_worktree",
      "exit_worktree"
    ]) {
      expect(registry.has(name), `${name} registered`).toBe(true)
    }

    const nbRead = dispatchToolRenderer(
      {
        id: "nb-1",
        name: "notebook_read",
        state: "success",
        durationMs: 14,
        args: { notebook_path: "notebooks/eval.ipynb", cell_start: 0, cell_end: 3 },
        preview: "eval.ipynb (4 cells)",
        fullOutput: "### Cell 0 [code]\nprint(1)\n"
      },
      baseToolCtx()
    )
    expect(nbRead.displayName).toBe("NotebookRead")
    expect(nbRead.argSummary).toBe("notebooks/eval.ipynb:0-3")
    expect(nbRead.headerLinkUrl).toBe("file:///workspace/app/notebooks/eval.ipynb")
    expect(nbRead.lines[0]?.text).toContain("Read 4 cells")

    const nbEdit = dispatchToolRenderer(
      {
        id: "nb-2",
        name: "notebook_edit",
        state: "success",
        args: { notebook_path: "notebooks/eval.ipynb", edit_mode: "insert", cell_type: "code" },
        fullOutput: JSON.stringify({
          ok: true,
          notebookPath: "/workspace/app/notebooks/eval.ipynb",
          editMode: "insert",
          cellIndex: 2,
          cellId: "cell-9",
          cellType: "code",
          cellCountBefore: 4,
          cellCountAfter: 5
        })
      },
      baseToolCtx()
    )
    expect(nbEdit.displayName).toBe("NotebookEdit")
    expect(nbEdit.lines[0]?.text).toContain("Inserted code cell #2 (cell-9) · 4 → 5 cells")
    expect(nbEdit.lines.some((l) => l.text.includes("{"))).toBe(false)

    const skillCard = dispatchToolRenderer(
      {
        id: "sk-1",
        name: "skill",
        state: "success",
        durationMs: 6,
        args: { name: "verify" },
        preview: "28 lines",
        fullOutput: '<skill name="verify" path="/workspace/app/.agents/skills/verify/SKILL.md">\n# Verify\n</skill>'
      },
      baseToolCtx()
    )
    expect(skillCard.displayName).toBe("Skill")
    expect(skillCard.argSummary).toBe("/verify")
    expect(skillCard.headerLinkUrl).toBe("file:///workspace/app/.agents/skills/verify/SKILL.md")
    expect(skillCard.lines[0]?.text).toContain("Loaded skill /verify (28 lines)")
    expect(skillCard.lines.some((l) => l.text.includes("<skill"))).toBe(false)

    const cronCreate = dispatchToolRenderer(
      {
        id: "cr-1",
        name: "cron_create",
        state: "success",
        args: { expression: "*/15 * * * *", prompt: "Check CI queue", scope: "durable" },
        fullOutput: JSON.stringify({
          ok: true,
          task: {
            id: "cron_abc",
            expression: "*/15 * * * *",
            prompt: "Check CI queue",
            scope: "durable"
          },
          nextFireAtIso: "2026-12-17T01:00:00.000Z"
        })
      },
      baseToolCtx()
    )
    expect(cronCreate.displayName).toBe("CronCreate")
    expect(cronCreate.badge?.label).toBe("Durable schedule")
    expect(cronCreate.lines[0]?.text).toContain("Scheduled cron_abc (*/15 * * * *)")
    expect(cronCreate.lines.some((l) => l.text.includes("{"))).toBe(false)

    const cronList = dispatchToolRenderer(
      {
        id: "cr-2",
        name: "cron_list",
        state: "success",
        fullOutput: JSON.stringify({
          ok: true,
          count: 1,
          tasks: [{ id: "cron_abc", expression: "*/15 * * * *", scope: "durable", prompt: "Check CI queue" }],
          missedTasks: []
        })
      },
      baseToolCtx()
    )
    expect(cronList.displayName).toBe("CronList")
    expect(cronList.lines[0]?.text).toContain("1 scheduled task")
    expect(cronList.lines[1]?.text).toContain("cron_abc · */15 * * * * [durable]")

    const cronDelete = dispatchToolRenderer(
      {
        id: "cr-3",
        name: "cron_delete",
        state: "success",
        args: { id: "cron_abc" },
        fullOutput: JSON.stringify({
          ok: true,
          deleted: { id: "cron_abc", expression: "*/15 * * * *" }
        })
      },
      baseToolCtx()
    )
    expect(cronDelete.displayName).toBe("CronDelete")
    expect(cronDelete.lines[0]?.text).toContain("Deleted scheduled task cron_abc (*/15 * * * *)")

    const wtEnter = dispatchToolRenderer(
      {
        id: "wt-1",
        name: "enter_worktree",
        state: "success",
        fullOutput: JSON.stringify({
          ok: true,
          name: "feat-vim",
          worktreePath: "/workspace/wt/feat-vim",
          branch: "feat/vim"
        })
      },
      baseToolCtx()
    )
    expect(wtEnter.displayName).toBe("EnterWorktree")
    expect(wtEnter.badge?.label).toBe("branch:feat/vim")
    expect(wtEnter.lines[0]?.text).toContain("Entered worktree /workspace/wt/feat-vim (branch feat/vim)")

    const wtExit = dispatchToolRenderer(
      {
        id: "wt-2",
        name: "exit_worktree",
        state: "success",
        fullOutput: JSON.stringify({
          ok: true,
          action: "keep",
          worktreePath: "/workspace/wt/feat-vim",
          restoredCwd: "/workspace/app",
          branch: "feat/vim"
        })
      },
      baseToolCtx()
    )
    expect(wtExit.displayName).toBe("ExitWorktree")
    expect(wtExit.badge?.label).toBe("Worktree kept")
    expect(wtExit.lines[0]?.text).toContain("Exited and kept worktree /workspace/wt/feat-vim")

    for (const plan of [nbRead, nbEdit, skillCard, cronCreate, cronList, cronDelete, wtEnter, wtExit]) {
      expect(BANNED_TOFU_GLYPHS.test(plan.displayName)).toBe(false)
      expect(BANNED_TOFU_GLYPHS.test(plan.argSummary)).toBe(false)
      for (const line of plan.lines) {
        expect(BANNED_TOFU_GLYPHS.test(line.gutter)).toBe(false)
        expect(BANNED_TOFU_GLYPHS.test(line.text)).toBe(false)
      }
    }
  })

  it("attaches OSC 8 workspace file:line links inside Markdown list items and blockquotes in OpenTUI", () => {
    expect(containsLinkableTarget("- Inspect src/tui/layout.ts:42", "/workspace/app")).toBe(true)
    expect(containsLinkableTarget("> Error in markdown.ts:780", "/workspace/app")).toBe(true)
    expect(containsLinkableTarget("Server running on 127.0.0.1:8093", "/workspace/app")).toBe(false)

    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { SyntaxStyle, TextRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        PSIONIC_DARK_THEME,
        createPsionicMarkdownRenderable,
        createToolCallRenderable,
        renderToolCall
      } from "./src/index.ts"
      import * as TR from "./src/tui/toolRenderers.ts"

      const setup = await createTestRenderer({ width: 96, height: 32 })
      try {
        const { renderer } = setup
        const syntax = SyntaxStyle.create(renderer.nativeScene)
        const md = createPsionicMarkdownRenderable(renderer, syntax, PSIONIC_DARK_THEME, {
          streaming: false,
          cwd: "/workspace/app",
          enableLinks: true,
          content: [
            "Top paragraph with src/tui/theme.ts:15.",
            "",
            "- First bullet referencing src/tui/layout.ts:42",
            "  - Nested bullet referencing markdown.ts:780",
            "1. Ordered item referencing packages/@openagentsinc/ui/index.ts:9",
            "",
            "> Blockquote referencing src/tui/diff.ts:1098 and [Guide](https://example.com/guide)"
          ].join("\\n")
        })
        renderer.root.add(md)

        // Also mount a truncated Edit tool card and verify single truncation indicator in rendered frame
        const oldLines = Array.from({ length: 20 }, (_, i) => "const a" + i + " = " + i)
        const newLines = oldLines.map((l) => l + " + 1")
        const editPlan = TR.renderToolCall(
          {
            id: "edit-frame-1",
            name: "edit",
            state: "success",
            rawArgs: JSON.stringify({
              filePath: "src/big.ts",
              oldString: oldLines.join("\\n"),
              newString: newLines.join("\\n")
            })
          },
          { theme: PSIONIC_DARK_THEME, verbose: false, cwd: "/workspace/app", enableLinks: true }
        )
        const editNode = TR.createToolCallRenderable(renderer, editPlan, PSIONIC_DARK_THEME)
        if (editNode) renderer.root.add(editNode)

        await setup.renderOnce()

        const urls = []
        const walk = (node) => {
          const tb = node._textBuffer
          const chunks = node._content?.chunks ?? node.content?.chunks ?? []
          for (const ch of chunks) {
            if (ch?.link?.url) urls.push(ch.link.url)
          }
          if (typeof node.getChildren === "function") {
            for (const child of node.getChildren()) walk(child)
          }
        }
        walk(md)

        const frame = setup.captureCharFrame()
        if (frame.includes("more diff lines")) {
          throw new Error("Duplicate inner diff truncation line leaked into frame:\\n" + frame)
        }
        if (!frame.includes("(ctrl+o to expand)")) {
          throw new Error("Expected single ctrl+o truncation hint in frame:\\n" + frame)
        }
        console.log(JSON.stringify({ ok: true, urls }))
      } finally {
        setup.renderer.destroy()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    }).trim()
    const parsed = JSON.parse(out.split("\n").pop() ?? "{}") as {
      ok?: boolean
      urls?: ReadonlyArray<string>
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.urls).toContain("file:///workspace/app/src/tui/theme.ts")
    expect(parsed.urls).toContain("file:///workspace/app/src/tui/layout.ts")
    expect(parsed.urls).toContain("file:///workspace/app/markdown.ts")
    expect(parsed.urls).toContain("file:///workspace/app/packages/@openagentsinc/ui/index.ts")
    expect(parsed.urls).toContain("file:///workspace/app/src/tui/diff.ts")
    expect(parsed.urls).toContain("https://example.com/guide")
  })

  it("classifies all Wave-3 read-only and modal slash commands as immediate in promptQueue", () => {
    const wave3Immediate = [
      "btw",
      "copy",
      "version",
      "release-notes",
      "changelog",
      "stats",
      "keybindings",
      "ide",
      "voice",
      "team",
      "terminal-setup",
      "color",
      "files",
      "cost"
    ]
    for (const name of wave3Immediate) {
      expect(SAFE_IMMEDIATE_COMMANDS.has(name), `SAFE_IMMEDIATE_COMMANDS has ${name}`).toBe(true)
      expect(isSafeImmediateSlashCommand(`/${name}`), `/${name} immediate`).toBe(true)
    }

    expect(isSafeImmediateSlashCommand("/btw what does flattenHunksToClassifiedLines do?")).toBe(true)
    expect(isSafeImmediateSlashCommand("/copy code")).toBe(true)
    expect(isSafeImmediateSlashCommand("/color status")).toBe(true)
    expect(isSafeImmediateSlashCommand("/color cyan")).toBe(true)
    expect(isSafeImmediateSlashCommand("/keybindings status")).toBe(true)
    expect(isSafeImmediateSlashCommand("/ide status")).toBe(true)
    expect(isSafeImmediateSlashCommand("/voice status")).toBe(true)
    expect(isSafeImmediateSlashCommand("/team status")).toBe(true)

    // Turn-starting / history-mutating commands remain queued
    expect(isSafeImmediateSlashCommand("/clear")).toBe(false)
    expect(isSafeImmediateSlashCommand("/compact")).toBe(false)
    expect(isSafeImmediateSlashCommand("/review")).toBe(false)
  })

  it("cancels pending Vim char-arg operators on Backspace/Escape (r<BS>) and snaps operators around pills", () => {
    // Bug A: r<BS>, r<Esc>, f<BS>, t<BS> must cancel cleanly instead of inserting 'h' or moving left
    let rBs = createVimState({ text: "abcdef", cursor: 2, mode: "normal" })
    rBs = feedVim(rBs, ["r", "<BS>"])
    expect(rBs.text).toBe("abcdef")
    expect(rBs.cursor).toBe(2)
    expect(rBs.pendingPrefix).toBeUndefined()

    let rEsc = createVimState({ text: "abcdef", cursor: 2, mode: "normal" })
    rEsc = feedVim(rEsc, ["r", "<Esc>"])
    expect(rEsc.text).toBe("abcdef")
    expect(rEsc.cursor).toBe(2)
    expect(rEsc.pendingPrefix).toBeUndefined()

    for (const prefix of ["f", "F", "t", "T"] as const) {
      let s = createVimState({ text: "ahbchd", cursor: 3, mode: "normal" })
      s = feedVim(s, [prefix, "<BS>"])
      expect(s.text).toBe("ahbchd")
      expect(s.cursor).toBe(3)
      expect(s.pendingPrefix).toBeUndefined()
      expect(s.lastFind).toBeUndefined()
    }

    // Normal Backspace with no pending operator still moves cursor left
    const moved = feedVim(createVimState({ text: "abcdef", cursor: 2, mode: "normal" }), ["<BS>"])
    expect(moved.cursor).toBe(1)

    // Bug B: d, c, x, y expand partial overlaps across [Image #N] and [Pasted text #N ...] pills
    const sample = "See [Image #1] and [Pasted text #2 (14 lines)] end"
    const imgStart = sample.indexOf("[Image #1]")
    const pasteStart = sample.indexOf("[Pasted text #2 (14 lines)]")

    // `x` on `[` or inside `[Image #1]` deletes the entire pill token
    const xOnBracket = feedVim(createVimState({ text: sample, cursor: imgStart, mode: "normal" }), ["x"])
    expect(xOnBracket.text).toBe("See  and [Pasted text #2 (14 lines)] end")
    expect(xOnBracket.register.text).toBe("[Image #1]")

    const xInside = feedVim(createVimState({ text: sample, cursor: imgStart + 3, mode: "normal" }), ["x"])
    expect(xInside.text).toBe("See  and [Pasted text #2 (14 lines)] end")

    // `dw` inside `[Image #1]` never leaves `[Im`
    const dwInside = feedVim(createVimState({ text: sample, cursor: imgStart + 1, mode: "normal" }), [
      "d",
      "w"
    ])
    expect(dwInside.text).toBe("See  and [Pasted text #2 (14 lines)] end")
    expect(dwInside.text).not.toContain("[Im")

    // `cw` inside `[Pasted text #2 (14 lines)]` replaces the whole pill cleanly
    const cwPaste = feedVim(
      createVimState({ text: sample, cursor: pasteStart + 8, mode: "normal" }),
      ["c", "w", "O", "K", "<Esc>"]
    )
    expect(cwPaste.text).toBe("See [Image #1] and OK end")

    // `yw` inside `[Image #1]` yanks the entire `[Image #1]` token
    const ywImg = feedVim(createVimState({ text: sample, cursor: imgStart + 2, mode: "normal" }), [
      "y",
      "w"
    ])
    expect(ywImg.register.text).toBe("[Image #1]")
    expect(ywImg.text).toBe(sample)

    // `dw` on `"See "` right before `[Image #1]` does NOT swallow the adjacent pill
    const dwBefore = feedVim(createVimState({ text: sample, cursor: 0, mode: "normal" }), ["d", "w"])
    expect(dwBefore.text).toBe("[Image #1] and [Pasted text #2 (14 lines)] end")
  })

  it("handles /effort max, bare-only /color modal, bare /export modal, and non-destructive /rename", () => {
    const tmpCwd = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rc08-cwd-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rc08-home-"))
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      tmpCwd,
      undefined,
      { homeDir: tmpHome, watchSkills: false }
    )

    try {
      // 1. /effort max -> xhigh (plus /agents effort max -> xhigh)
      const effortMax = session.handleInput("/effort max")
      expect(effortMax.kind).toBe("output")
      if (effortMax.kind === "output") {
        expect(effortMax.switchedEffort).toBe("xhigh")
      }
      expect(session.getReasoningEffort()).toBe("xhigh")

      const subEffortMax = session.handleInput("/agents effort max")
      expect(subEffortMax.kind).toBe("output")
      expect(session.getSubagentEffort()).toBe("xhigh")

      // 2. /color sets openModal: "color" ONLY on bare /color, NOT /color status or /color list
      const bareColor = session.handleInput("/color")
      expect(bareColor.kind).toBe("output")
      if (bareColor.kind === "output") {
        expect(bareColor.openModal).toBe("color")
      }

      const colorStatus = session.handleInput("/color status")
      expect(colorStatus.kind).toBe("output")
      if (colorStatus.kind === "output") {
        expect(colorStatus.openModal).toBeUndefined()
      }

      const colorList = session.handleInput("/color list")
      expect(colorList.kind).toBe("output")
      if (colorList.kind === "output") {
        expect(colorList.openModal).toBeUndefined()
      }

      const colorSet = session.handleInput("/color emerald")
      expect(colorSet.kind).toBe("output")
      if (colorSet.kind === "output") {
        expect(colorSet.openModal).toBeUndefined()
      }
      expect(session.getSessionColor()).toBe("emerald")

      // 3. /export: bare /export includes openModal: "export" alongside kind: "export";
      //    explicit path/flag args omit openModal and preserve exact export fields
      const bareExport = session.handleInput("/export")
      expect(bareExport).toEqual({
        kind: "export",
        outputPath: undefined,
        format: undefined,
        redact: true,
        allSubagents: false,
        force: false,
        openModal: "export"
      })

      const argExport = session.handleInput("/export --atif out.atif.json")
      expect(argExport).toEqual({
        kind: "export",
        outputPath: "out.atif.json",
        format: "atif",
        redact: true,
        allSubagents: false,
        force: false
      })

      // Modal handler registration intercepts bare /export cleanly in TUI
      let modalOpened = false
      const unsub = session.registerModalHandler("export", () => {
        modalOpened = true
        return { kind: "output", text: "OPENED_EXPORT_MODAL", openModal: "export" }
      })
      const intercepted = session.handleInput("/export")
      expect(modalOpened).toBe(true)
      expect(intercepted.kind).toBe("output")
      if (intercepted.kind === "output") {
        expect(intercepted.openModal).toBe("export")
      }
      unsub()

      // 4. /rename: sets title, bare /rename keeps title intact, /rename --clear unsets it
      const setTitle = session.handleInput("/rename RC-08 Verification")
      expect(setTitle.kind).toBe("output")
      expect(session.getSessionName()).toBe("RC-08 Verification")

      const bareRename = session.handleInput("/rename")
      expect(bareRename.kind).toBe("output")
      expect(session.getSessionName()).toBe("RC-08 Verification")
      if (bareRename.kind === "output") {
        expect(bareRename.text).toContain("RC-08 Verification")
      }

      const clearRename = session.handleInput("/rename --clear")
      expect(clearRename.kind).toBe("output")
      expect(session.getSessionName()).toBeUndefined()
    } finally {
      session.close()
      fs.rmSync(tmpCwd, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
