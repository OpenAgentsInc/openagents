import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  SUPPORTED_COMPLETION_SHELLS,
  generateShellCompletion,
  runCompletionCli
} from "../src/modes/completionCli.ts"
import {
  StatsModalController,
  aggregateLocalStats,
  buildStatsModalSummaryText,
  computeActivityStreaks,
  renderActivityHeatmap,
  renderSparkline
} from "../src/tui/statsModal.ts"
import {
  SUPPORTED_TERMINAL_IDS,
  TerminalSetupModalController,
  applyTerminalRecipe,
  detectTerminalEnvironment,
  getTerminalSetupRecipes,
  previewTerminalRecipe
} from "../src/tui/terminalSetupModal.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 3H — /stats Cross-Session Local Analytics Modal", () => {
  it("aggregates local JSONL sessions, streaks, cache hits, top models, workspaces, heatmap & sparklines with zero cloud billing", () => {
    const homeDir = makeTempDir("oa-w3h-stats-")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })

    // Session 1: 2 days ago + yesterday
    const s1Lines = [
      JSON.stringify({
        type: "session_start",
        ts: "2026-12-14T10:00:00.000Z",
        sessionId: "sess-1",
        cwd: "/work/repo-alpha",
        provider: "psionic-pq4a",
        model: "local/pq4a",
        baseUrl: "http://127.0.0.1:8093/v1"
      }),
      JSON.stringify({
        type: "tool_call",
        ts: "2026-12-14T10:01:00.000Z",
        turn: 1,
        round: 1,
        id: "tc-1",
        name: "read",
        arguments: "{}",
        summary: "read",
        deduped: false,
        ok: true,
        preview: "ok",
        durationMs: 12
      }),
      JSON.stringify({
        type: "assistant_turn",
        ts: "2026-12-14T10:02:00.000Z",
        turn: 1,
        text: "Done.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 1000, outputTokens: 250, cachedInputTokens: 800 },
        metrics: { tokensPerSecond: 48.0, outputTokens: 250, elapsedMs: 5200, estimated: false }
      }),
      JSON.stringify({
        type: "assistant_turn",
        ts: "2026-12-15T11:00:00.000Z",
        turn: 2,
        text: "Next.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 2000, outputTokens: 500, cachedInputTokens: 1600 },
        metrics: { tokensPerSecond: 52.0, outputTokens: 500, elapsedMs: 9600, estimated: false }
      })
    ]
    fs.writeFileSync(path.join(sessionsDir, "2026-12-14_sess-1.jsonl"), `${s1Lines.join("\n")}\n`)

    // Session 2: today on a different local model & workspace
    const s2Lines = [
      JSON.stringify({
        type: "session_start",
        ts: "2026-12-16T09:00:00.000Z",
        sessionId: "sess-2",
        cwd: "/work/repo-beta",
        provider: "psionic-inkling",
        model: "local/psionic-inkling-2-mini",
        baseUrl: "http://127.0.0.1:18794/v1"
      }),
      JSON.stringify({
        type: "assistant_turn",
        ts: "2026-12-16T09:05:00.000Z",
        turn: 1,
        text: "Hi.",
        reasoning: "",
        rounds: 1,
        forcedSynthesis: false,
        usage: { inputTokens: 500, outputTokens: 100, cachedInputTokens: 250 },
        metrics: { tokensPerSecond: 80.0, outputTokens: 100, elapsedMs: 1250, estimated: false }
      })
    ]
    fs.writeFileSync(path.join(sessionsDir, "2026-12-16_sess-2.jsonl"), `${s2Lines.join("\n")}\n`)

    const report = aggregateLocalStats({
      homeDir,
      now: new Date("2026-12-16T18:00:00.000Z"),
      useUtc: true
    })

    expect(report.totalSessions).toBe(2)
    expect(report.totalTurns).toBe(3)
    expect(report.totalToolCalls).toBe(1)
    expect(report.totalInputTokens).toBe(3500)
    expect(report.totalOutputTokens).toBe(850)
    expect(report.totalCachedInputTokens).toBe(2650)
    expect(report.totalTokens).toBe(4350)
    expect(report.cacheHitRate).toBeCloseTo(2650 / 3500, 3)
    expect(report.currentStreakDays).toBe(3)
    expect(report.longestStreakDays).toBe(3)
    expect(report.activeDays).toBe(3)
    expect(report.models[0]?.model).toBe("local/pq4a")
    expect(report.workspaces[0]?.label).toBe("repo-alpha")

    // Heatmap 12w & 52w
    const hm12 = renderActivityHeatmap(report.dailyBuckets, { range: "12w", metric: "tokens" })
    expect(hm12.rows).toHaveLength(7)
    expect(hm12.weeks).toBeGreaterThanOrEqual(12)
    expect(hm12.rows.some((r) => /[░▒▓█]/.test(r.line))).toBe(true)

    const hm52 = renderActivityHeatmap(report.dailyBuckets, { range: "52w", metric: "turns" })
    expect(hm52.rows).toHaveLength(7)
    expect(hm52.weeks).toBeGreaterThanOrEqual(52)

    // Sparklines
    const spark = renderSparkline([0, 10, 50, 100, 25])
    expect(spark).toHaveLength(5)
    expect(spark[0]).toBe("▁")
    expect(spark[3]).toBe("█")

    // Summary text has zero USD / cloud billing strings
    const summaryText = buildStatsModalSummaryText(report)
    expect(summaryText).not.toMatch(/USD|\$[0-9]|OpenAgents Cloud/i)

    // Interactive controller tab switching, range/metric toggle, and Esc close
    const controller = new StatsModalController({ report })
    expect(controller.getState().activeTabId).toBe("overview")
    controller.handleKey({ name: "tab", sequence: "\t", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe("models")
    controller.handleKey({ name: "w", sequence: "w", ctrl: false, meta: false, shift: false })
    expect(controller.getState().heatmapRange).toBe("52w")
    controller.handleKey({ name: "m", sequence: "m", ctrl: false, meta: false, shift: false })
    expect(controller.getState().metric).toBe("turns")
    const closed = controller.handleKey({
      name: "escape",
      sequence: "\x1b",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(closed.handled).toBe(true)
    expect("close" in closed && closed.close).toBe(true)
  })

  it("computes historical longest vs broken current streaks accurately", () => {
    const active = new Set([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-10"
    ])
    const s = computeActivityStreaks(active, "2026-12-16")
    expect(s.longestStreakDays).toBe(4)
    expect(s.currentStreakDays).toBe(0)
  })
})

describe("Wave 3H — /terminal-setup Wizard Modal", () => {
  it("detects all 8 supported terminals accurately including tmux + outer terminal", () => {
    expect(detectTerminalEnvironment({ TERM_PROGRAM: "ghostty" }).id).toBe("ghostty")
    expect(detectTerminalEnvironment({ TERM_PROGRAM: "iTerm.app" }).id).toBe("iterm2")
    expect(detectTerminalEnvironment({ TERM_PROGRAM: "WezTerm" }).id).toBe("wezterm")
    expect(detectTerminalEnvironment({ KITTY_WINDOW_ID: "1" }).id).toBe("kitty")
    expect(detectTerminalEnvironment({ TERM_PROGRAM: "vscode" }).id).toBe("vscode")
    expect(detectTerminalEnvironment({ ALACRITTY_SOCKET: "/tmp/a.sock" }).id).toBe("alacritty")
    expect(detectTerminalEnvironment({ TERM_PROGRAM: "Apple_Terminal" }).id).toBe("apple-terminal")

    const tmuxGhostty = detectTerminalEnvironment({
      TMUX: "/tmp/tmux-1000/default,123,0",
      GHOSTTY_RESOURCES_DIR: "/Applications/Ghostty.app"
    })
    expect(tmuxGhostty.id).toBe("tmux")
    expect(tmuxGhostty.insideTmux).toBe(true)
    expect(tmuxGhostty.outerTerminalId).toBe("ghostty")

    for (const id of SUPPORTED_TERMINAL_IDS) {
      expect(getTerminalSetupRecipes(id).length).toBeGreaterThan(0)
    }
  })

  it("supports dry-run preview, idempotent safe apply with backup, and refuses malformed VS Code JSON", () => {
    const homeDir = makeTempDir("oa-w3h-termsetup-")

    // 1. Ghostty append-block dry-run -> apply -> idempotent re-check
    const ghosttyRecipe = getTerminalSetupRecipes("ghostty", { homeDir, platform: "linux" })[0]!
    const configPath = ghosttyRecipe.configPath!
    fs.mkdirSync(path.dirname(configPath), { recursive: true })
    fs.writeFileSync(configPath, "font-size = 13\n", "utf8")

    const dry = applyTerminalRecipe(ghosttyRecipe, { dryRun: true })
    expect(dry.ok).toBe(true)
    expect(dry.applied).toBe(false)
    expect(dry.diffPreview).toContain("keybind = shift+enter=text:\\n")
    expect(fs.readFileSync(configPath, "utf8")).toBe("font-size = 13\n")

    const applied = applyTerminalRecipe(ghosttyRecipe, { dryRun: false })
    expect(applied.ok).toBe(true)
    expect(applied.applied).toBe(true)
    expect(applied.backupPath).toBeTruthy()
    expect(fs.existsSync(applied.backupPath!)).toBe(true)
    expect(fs.readFileSync(configPath, "utf8")).toContain("font-size = 13")
    expect(fs.readFileSync(configPath, "utf8")).toContain(ghosttyRecipe.marker)

    // Second apply is idempotent (no duplicate block)
    const second = applyTerminalRecipe(ghosttyRecipe, { dryRun: false })
    expect(second.alreadyConfigured).toBe(true)
    expect(second.applied).toBe(false)

    // 2. VS Code keybindings.json safe JSON merge + refusal on invalid JSON
    const vscodeRecipe = getTerminalSetupRecipes("vscode", { homeDir, platform: "linux" })[0]!
    const kbPath = vscodeRecipe.configPath!
    fs.mkdirSync(path.dirname(kbPath), { recursive: true })
    fs.writeFileSync(kbPath, "{ invalid json !!!", "utf8")

    const badPreview = previewTerminalRecipe(vscodeRecipe)
    expect(badPreview.canAutoApply).toBe(false)
    expect(badPreview.error).toContain("refusing to overwrite")
    expect(fs.readFileSync(kbPath, "utf8")).toBe("{ invalid json !!!")

    // Valid JSONC array merges cleanly
    fs.writeFileSync(kbPath, '// user keybindings\n[{"key":"ctrl+k","command":"noop"}]\n', "utf8")
    const merged = applyTerminalRecipe(vscodeRecipe, { dryRun: false })
    expect(merged.ok).toBe(true)
    expect(merged.applied).toBe(true)
    const parsedKb = JSON.parse(fs.readFileSync(kbPath, "utf8"))
    expect(parsedKb).toHaveLength(2)
    expect(parsedKb[0].key).toBe("ctrl+k")
    expect(parsedKb[1].key).toBe("shift+enter")

    // 3. Modal controller requires explicit confirmation ('a' -> 'y') before writing
    const controller = new TerminalSetupModalController({
      env: { TMUX: "/tmp/tmux" },
      homeDir,
      platform: "linux"
    })
    controller.handleKey({ name: "a", sequence: "a", ctrl: false, meta: false, shift: false })
    expect(controller.getState().confirmingApply).toBe(true)
    // Cancel with 'n' leaves ~/.tmux.conf untouched
    controller.handleKey({ name: "n", sequence: "n", ctrl: false, meta: false, shift: false })
    expect(controller.getState().confirmingApply).toBe(false)
    expect(fs.existsSync(path.join(homeDir, ".tmux.conf"))).toBe(false)
  })
})

describe("Wave 3H — Shell Completions CLI (bash | zsh | fish)", () => {
  it("generates valid profile-accurate scripts for bash, zsh, and fish from the --help source of truth", async () => {
    const isCloudProfile =
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    const forbiddenLocalOnlyTokens = [
      "login",
      "logout",
      "whoami",
      "self-hosted-runner",
      "--cloud",
      "--rsi-cloud",
      "--rsi-cap",
      "--max-budget-usd",
      "workos",
      "openagents.com",
      "api.openai.com",
      "api.anthropic.com",
      "tbench"
    ]

    for (const shell of SUPPORTED_COMPLETION_SHELLS) {
      const script = generateShellCompletion(shell)
      expect(script.length).toBeGreaterThan(500)
      expect(script).toContain("psionic-code")
      expect(script).toContain("psi")
      expect(script).toContain("doctor")
      expect(script).toContain("completion")
      if (shell === "fish") {
        expect(script).toContain("-l local")
        expect(script).toContain("-l permission-mode")
      } else {
        expect(script).toContain("--local")
        expect(script).toContain("--permission-mode")
      }

      const lower = script.toLowerCase()
      if (!isCloudProfile) {
        for (const bad of forbiddenLocalOnlyTokens) {
          expect(lower).not.toContain(bad)
        }
      } else {
        expect(lower).toContain("login")
        expect(lower).toContain("whoami")
        expect(lower).toContain("cloud")
      }
    }

    expect(generateShellCompletion("bash")).toContain("complete -F _psionic_code_completions psionic-code")
    expect(generateShellCompletion("zsh")).toContain("#compdef psionic-code psi")
    expect(generateShellCompletion("fish")).toContain('complete -c psionic-code -n "__fish_use_subcommand"')

    // CLI invocation: stdout, --output file, --help, and invalid shell exit 2
    let out = ""
    let err = ""
    const codeZsh = await runCompletionCli(["zsh"], {
      writeStdout: (c) => {
        out += c
      },
      writeStderr: (c) => {
        err += c
      }
    })
    expect(codeZsh).toBe(0)
    expect(err).toBe("")
    expect(out).toContain("#compdef psionic-code psi")

    const tmpDir = makeTempDir("oa-w3h-comp-")
    const targetFile = path.join(tmpDir, "psionic.fish")
    let outFile = ""
    const codeFish = await runCompletionCli(["fish", "--output", targetFile], {
      writeStdout: (c) => {
        outFile += c
      }
    })
    expect(codeFish).toBe(0)
    expect(outFile).toContain(targetFile)
    expect(fs.readFileSync(targetFile, "utf8")).toContain("complete -c psionic-code")

    let badErr = ""
    const codeBad = await runCompletionCli(["powershell"], {
      writeStderr: (c) => {
        badErr += c
      }
    })
    expect(codeBad).toBe(2)
    expect(badErr).toContain("Unsupported shell")
  })
})
