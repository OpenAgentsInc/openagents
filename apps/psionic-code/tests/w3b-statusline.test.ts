import { describe, expect, it, vi } from "vitest"
import {
  StatusLineController,
  buildStatusLineSnapshot,
  parseStatusLineConfig,
  sanitizeStatusLineOutput,
  stripStatusLineAnsi
} from "../src/tui/statusLine.ts"

describe("Wave 3B — Custom Shell-Script statusLine HUD", () => {
  it("parses string and object configs and builds local-Psionic JSON snapshots", () => {
    const fromStr = parseStatusLineConfig("jq -r .model.id", "user")
    expect(fromStr).toMatchObject({
      enabled: true,
      command: "jq -r .model.id",
      debounceMs: 300,
      timeoutMs: 2_000,
      padding: 0,
      source: "user"
    })

    const fromObj = parseStatusLineConfig(
      { command: "echo hi", debounceMs: 150, timeoutMs: 1_500, padding: 1 },
      "project"
    )
    expect(fromObj).toMatchObject({
      enabled: true,
      command: "echo hi",
      debounceMs: 150,
      timeoutMs: 1_500,
      padding: 1,
      source: "project"
    })

    expect(parseStatusLineConfig("")).toBeUndefined()
    expect(parseStatusLineConfig({ command: "   " })).toBeUndefined()

    const snapshot = buildStatusLineSnapshot({
      sessionId: "sess_1",
      modelId: "local/pq4a",
      provider: "psionic-pq4a",
      cwd: "/tmp/repo",
      gitBranch: "main",
      usedTokens: 25_000,
      totalTokens: 100_000,
      untilAutocompactTokens: 60_000,
      totalInputTokens: 20_000,
      totalOutputTokens: 5_000,
      cacheHitPercent: 82.4,
      permissionMode: "acceptEdits",
      vimMode: "NORMAL"
    })

    expect(snapshot.model.id).toBe("local/pq4a")
    expect(snapshot.workspace.current_dir).toBe("/tmp/repo")
    expect(snapshot.workspace.git_branch).toBe("main")
    expect(snapshot.context_window.used_percentage).toBe(25)
    expect(snapshot.context_window.remaining_percentage).toBe(75)
    expect(snapshot.mode.execution_mode).toBe("local")
    expect(snapshot.mode.permission_mode).toBe("acceptEdits")
    expect(snapshot.cost.total_input_tokens).toBe(20_000)
    expect(JSON.stringify(snapshot)).not.toContain("usd")
  })

  it("sanitizes ANSI output to a safe single line preserving SGR colors and stripping unsafe escapes", () => {
    const raw =
      "\n\x1b]0;evil-title\x07\x1b[2J\x1b[32mPQ4A\x1b[0m · \x1b[36mmain\x1b[1m · 25%\nsecond line ignored"
    const res = sanitizeStatusLineOutput(raw)
    expect(res.plainText).toBe("PQ4A · main · 25%")
    expect(res.line).toContain("\x1b[32m")
    expect(res.line).toContain("\x1b[36m")
    expect(res.line).not.toContain("\x1b]0;")
    expect(res.line).not.toContain("\x1b[2J")
    expect(res.line.endsWith("\x1b[0m")).toBe(true)
    expect(stripStatusLineAnsi(res.line)).toBe("PQ4A · main · 25%")

    // Truncates cleanly on maxWidth while keeping SGR reset
    const truncated = sanitizeStatusLineOutput("\x1b[33mabcdefghij\x1b[0m", 6)
    expect(truncated.truncated).toBe(true)
    expect(truncated.plainText).toBe("abcde…")
    expect(truncated.visibleWidth).toBe(6)
    expect(truncated.line.endsWith("\x1b[0m")).toBe(true)
  })

  it("debounces rapid updates, deduplicates unchanged snapshots, aborts superseded runs, and blocks untrusted project configs", async () => {
    vi.useFakeTimers()
    try {
      const calls: Array<{ stdinJson: string; signal: AbortSignal }> = []
      const pendingResolvers: Array<() => void> = []

      const controller = new StatusLineController({
        config: parseStatusLineConfig({ command: "custom-hud", debounceMs: 300 }, "user"),
        execCommand: ({ stdinJson, signal }) => {
          calls.push({ stdinJson, signal })
          return new Promise((resolve) => {
            pendingResolvers.push(() =>
              resolve({ stdout: `run-${calls.length}`, exitCode: 0 })
            )
          })
        }
      })

      const snap1 = buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: "/tmp/repo",
        usedTokens: 1000,
        totalTokens: 10_000
      })
      const snap2 = buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: "/tmp/repo",
        usedTokens: 2000,
        totalTokens: 10_000
      })

      // Rapid updates within 300ms collapse into one execution for snap2
      controller.updateSnapshot(snap1)
      vi.advanceTimersByTime(150)
      controller.updateSnapshot(snap2)
      vi.advanceTimersByTime(299)
      expect(calls.length).toBe(0)

      vi.advanceTimersByTime(1)
      expect(calls.length).toBe(1)
      expect(JSON.parse(calls[0]!.stdinJson).context_window.used_tokens).toBe(2000)

      // Trigger a newer snapshot while run 1 is still in flight -> aborts run 1
      const snap3 = buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: "/tmp/repo",
        usedTokens: 3000,
        totalTokens: 10_000
      })
      controller.updateSnapshot(snap3)
      vi.advanceTimersByTime(300)
      expect(calls.length).toBe(2)
      expect(calls[0]!.signal.aborted).toBe(true)
      expect(calls[1]!.signal.aborted).toBe(false)

      // Even if run 1 finishes late, stale output is ignored and run 2 wins
      pendingResolvers[0]!()
      pendingResolvers[1]!()
      await Promise.resolve()
      await Promise.resolve()
      expect(controller.getState().status).toBe("ok")
      expect(controller.getState().plainText).toBe("run-2")

      // Identical snapshot is deduplicated
      controller.updateSnapshot(snap3)
      vi.advanceTimersByTime(400)
      expect(calls.length).toBe(2)

      controller.dispose()
      expect(controller.isDisposed()).toBe(true)
    } finally {
      vi.useRealTimers()
    }

    // Trust gate blocks project/local-scoped scripts when untrusted
    const untrusted = new StatusLineController({
      config: parseStatusLineConfig({ command: "echo nope" }, "project"),
      trustedWorkspace: false
    })
    expect(untrusted.getState().status).toBe("blocked-untrusted")
    const afterRun = await untrusted.runNow(
      buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: "/tmp/repo",
        usedTokens: 100,
        totalTokens: 1000
      })
    )
    expect(afterRun.status).toBe("blocked-untrusted")
    untrusted.dispose()
  })

  it("executes a real shell script piping JSON over stdin, enforces timeouts, and cleans up on dispose()", async () => {
    const controller = new StatusLineController({
      config: parseStatusLineConfig(
        {
          command:
            "node -e \"const d=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write('\\x1b[34m'+d.model.id+'\\x1b[0m · '+d.workspace.git_branch+' · '+d.context_window.used_percentage+'%')\"",
          debounceMs: 0,
          timeoutMs: 3_000
        },
        "user"
      ),
      maxWidth: 60
    })

    const state = await controller.runNow(
      buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: process.cwd(),
        gitBranch: "feat/w3b",
        usedTokens: 42_000,
        totalTokens: 100_000
      })
    )

    expect(state.status).toBe("ok")
    expect(state.plainText).toBe("local/pq4a · feat/w3b · 42%")
    expect(state.line).toContain("\x1b[34m")
    expect(state.line.endsWith("\x1b[0m")).toBe(true)
    controller.dispose()

    // Timeout guard kills hung shell script
    const slowController = new StatusLineController({
      config: parseStatusLineConfig(
        {
          command: "node -e \"setTimeout(() => {}, 5000)\"",
          debounceMs: 0,
          timeoutMs: 120
        },
        "user"
      )
    })
    const timedOutState = await slowController.runNow(
      buildStatusLineSnapshot({
        modelId: "local/pq4a",
        cwd: process.cwd(),
        usedTokens: 100,
        totalTokens: 1000
      })
    )
    expect(timedOutState.status).toBe("timeout")
    expect(timedOutState.error).toContain("timed out")
    slowController.dispose()
  })
})
