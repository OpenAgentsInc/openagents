import { describe, expect, it } from "vitest"
import { DARKLIT_PSIONIC_THEME, LIGHT_PSIONIC_THEME, MONO_PSIONIC_THEME } from "../src/tui/theme.ts"
import { parseAnsiSgrSpans } from "../src/tui/renderers/ansiSgr.ts"
import {
  BashTailBuffer,
  formatBashHeaderDisplay,
  renderBashTool,
  stripLeadingRunWord
} from "../src/tui/renderers/shellRenderers.ts"
import type { ToolRenderContext } from "../src/tui/renderers/renderShared.ts"

function makeCtx(overrides: Partial<ToolRenderContext> = {}): ToolRenderContext {
  return {
    theme: DARKLIT_PSIONIC_THEME,
    verbose: false,
    maxWidth: 96,
    enableLinks: true,
    ...overrides
  }
}

describe("GB-04: Bash description-first UX & header normalization (#14860)", () => {
  describe("stripLeadingRunWord", () => {
    it("strips a single leading Run / Running on whole-word boundary case-insensitively", () => {
      expect(stripLeadingRunWord("Run the tests")).toBe("the tests")
      expect(stripLeadingRunWord("Running unit checks")).toBe("unit checks")
      expect(stripLeadingRunWord("  RUN   the build  ")).toBe("the build")
      expect(stripLeadingRunWord("running\tintegration suite")).toBe("integration suite")
      expect(stripLeadingRunWord("Run Run tests")).toBe("Run tests")
    })

    it("leaves words starting with run intact (runtime, runner, etc.)", () => {
      expect(stripLeadingRunWord("runtime config")).toBe("runtime config")
      expect(stripLeadingRunWord("Runner diagnostics")).toBe("Runner diagnostics")
      expect(stripLeadingRunWord("runbook validation")).toBe("runbook validation")
    })

    it("guards bare Run / Running and empty strings", () => {
      expect(stripLeadingRunWord("Run")).toBe("Run")
      expect(stripLeadingRunWord("Running")).toBe("Running")
      expect(stripLeadingRunWord("  Run  ")).toBe("Run")
      expect(stripLeadingRunWord("   ")).toBe("")
    })
  })

  describe("formatBashHeaderDisplay", () => {
    const cwd = "/Users/alice/work/openagents"

    it("strips redundant leading cd <cwd> && for unquoted, quoted, trailing-slash, and dot paths", () => {
      expect(formatBashHeaderDisplay(`cd ${cwd} && pnpm test`, cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay(`cd ${cwd}/ && pnpm test`, cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay(`cd "${cwd}" && pnpm test`, cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay(`cd '${cwd}/' && pnpm test`, cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay("cd . && pnpm test", cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay("cd ./ && pnpm test", cwd)).toBe("pnpm test")
      expect(formatBashHeaderDisplay(`cd "${cwd}"&&pnpm test`, cwd)).toBe("pnpm test")
    })

    it("handles paths containing spaces (quoted and backslash-escaped)", () => {
      const spaceCwd = "/Users/alice/my project/openagents"
      expect(formatBashHeaderDisplay(`cd "${spaceCwd}" && pnpm check`, spaceCwd)).toBe("pnpm check")
      expect(formatBashHeaderDisplay(`cd '${spaceCwd}/' && pnpm check`, spaceCwd)).toBe("pnpm check")
      expect(
        formatBashHeaderDisplay("cd /Users/alice/my\\ project/openagents && pnpm check", spaceCwd)
      ).toBe("pnpm check")
    })

    it("preserves non-matching cd targets, non-&& separators, and commands when cwd is absent", () => {
      expect(formatBashHeaderDisplay("cd /other/repo && pnpm test", cwd)).toBe(
        "cd /other/repo && pnpm test"
      )
      expect(formatBashHeaderDisplay(`cd ${cwd}; pnpm test`, cwd)).toBe(`cd ${cwd}; pnpm test`)
      expect(formatBashHeaderDisplay(`cd ${cwd} || pnpm test`, cwd)).toBe(`cd ${cwd} || pnpm test`)
      expect(formatBashHeaderDisplay(`cd ${cwd} && pnpm test`)).toBe(`cd ${cwd} && pnpm test`)
      expect(formatBashHeaderDisplay(`cd ${cwd} &&   `, cwd)).toBe(`cd ${cwd} &&`)
    })

    it("flattens embedded newlines, carriage returns, tabs, and whitespace runs without mutating source", () => {
      const original = `cd ${cwd} &&\r\n  pnpm --dir apps/psionic-code \\\n\ttest:local   --run`
      const formatted = formatBashHeaderDisplay(original, cwd)
      expect(formatted).toBe("pnpm --dir apps/psionic-code \\ test:local --run")
      expect(original).toContain("\r\n")
    })
  })

  describe("renderBashTool description-first layout", () => {
    const cwd = "/Users/alice/work/openagents"

    it("hides $ <command> when settled & collapsed with description, and shows it in running/preview/expanded", () => {
      const command = `cd ${cwd} && pnpm --dir apps/psionic-code test:local`
      const baseInput = {
        id: "bash-desc-1",
        name: "bash",
        args: { command, description: "Run local unit tests" },
        stdout: "PASS tests/foo.test.ts\n",
        exitCode: 0,
        durationMs: 850
      } as const

      const collapsed = renderBashTool(
        { ...baseInput, state: "success", outcome: "ok" },
        makeCtx({ cwd, expansionMode: "collapsed" })
      )
      expect(collapsed.displayName).toBe("Run local unit tests")
      expect(collapsed.argSummary).toBe("")
      expect(collapsed.lines.some((l) => l.gutter === "  $  ")).toBe(false)
      expect(collapsed.lines[0]?.text).toBe("PASS tests/foo.test.ts")

      const preview = renderBashTool(
        { ...baseInput, state: "success", outcome: "ok" },
        makeCtx({ cwd, expansionMode: "preview" })
      )
      expect(preview.displayName).toBe("Run local unit tests")
      expect(preview.lines[0]?.gutter).toBe("  $  ")
      expect(preview.lines[0]?.gutterSelectable).toBe(false)
      expect(preview.lines[0]?.text).toBe(command)
      expect(preview.lines[1]?.text).toBe("PASS tests/foo.test.ts")

      const expanded = renderBashTool(
        { ...baseInput, state: "success", outcome: "ok" },
        makeCtx({ cwd, expansionMode: "expanded" })
      )
      expect(expanded.lines[0]?.gutter).toBe("  $  ")
      expect(expanded.lines[0]?.text).toBe(command)

      const running = renderBashTool(
        {
          ...baseInput,
          state: "running",
          elapsedMs: 1_200,
          liveTail: [{ stream: "stdout", text: "running..." }]
        },
        makeCtx({ cwd, expansionMode: "collapsed" })
      )
      expect(running.displayName).toBe("Run local unit tests")
      expect(running.lines[0]?.gutter).toBe("  $  ")
      expect(running.lines[0]?.gutterSelectable).toBe(false)
      expect(running.lines[0]?.text).toBe(command)
      const statusRow = running.lines[running.lines.length - 1]
      expect(statusRow?.text).toContain("(ctrl+b to run in background)")
      expect(statusRow?.isLiveOnly).toBe(true)
    })

    it("never produces 'Run Run' or 'Run Running' for bare Run/Running descriptions and supports desc alias", () => {
      const bareRun = renderBashTool(
        {
          id: "bash-bare-run",
          name: "bash",
          state: "success",
          args: { command: "echo ok", description: "Run" },
          stdout: "ok\n",
          exitCode: 0
        },
        makeCtx()
      )
      expect(bareRun.displayName).toBe("Run")
      expect(bareRun.argSummary).toBe("")

      const bareRunning = renderBashTool(
        {
          id: "bash-bare-running",
          name: "bash",
          state: "success",
          args: { command: "echo ok", desc: "  Running  " },
          stdout: "ok\n",
          exitCode: 0
        },
        makeCtx()
      )
      expect(bareRunning.displayName).toBe("Run")

      const runtimeDesc = renderBashTool(
        {
          id: "bash-runtime",
          name: "bash",
          state: "success",
          args: { command: "echo ok", description: "runtime config check" },
          stdout: "ok\n",
          exitCode: 0
        },
        makeCtx()
      )
      expect(runtimeDesc.displayName).toBe("Run runtime config check")
    })

    it("renders multiline commands verbatim with '  $  ' gutter on line 1 and '     ' on continuations", () => {
      const multilineCmd = "set -e\necho step 1\necho step 2"
      const expanded = renderBashTool(
        {
          id: "bash-multi",
          name: "bash",
          state: "success",
          args: { command: multilineCmd, description: "Execute release steps" },
          stdout: "step 1\nstep 2\n",
          exitCode: 0
        },
        makeCtx({ expansionMode: "expanded" })
      )

      expect(expanded.lines[0]?.gutter).toBe("  $  ")
      expect(expanded.lines[0]?.gutterSelectable).toBe(false)
      expect(expanded.lines[0]?.text).toBe("set -e")
      expect(expanded.lines[1]?.gutter).toBe("     ")
      expect(expanded.lines[1]?.gutterSelectable).toBe(false)
      expect(expanded.lines[1]?.text).toBe("echo step 1")
      expect(expanded.lines[2]?.gutter).toBe("     ")
      expect(expanded.lines[2]?.text).toBe("echo step 2")
      expect(expanded.lines[3]?.text).toBe("step 1")
    })

    it("still renders (No output) when expanded with description and empty stdout/stderr", () => {
      const plan = renderBashTool(
        {
          id: "bash-empty-desc",
          name: "bash",
          state: "success",
          args: { command: "mkdir -p tmp", description: "Create tmp directory" },
          exitCode: 0,
          durationMs: 12
        },
        makeCtx({ expansionMode: "expanded" })
      )
      expect(plan.lines[0]?.gutter).toBe("  $  ")
      expect(plan.lines[0]?.text).toBe("mkdir -p tmp")
      expect(plan.lines[1]?.text).toBe("(No output) · 12ms")
    })

    it("without description: omits $ row on short unmodified commands, prepends verbatim $ row when expanded & header was modified", () => {
      const shortExpanded = renderBashTool(
        {
          id: "bash-short",
          name: "bash",
          state: "success",
          args: { command: "gh issue list --json number,title,labels" },
          stdout: "[]\n",
          exitCode: 0
        },
        makeCtx({ cwd, expansionMode: "expanded" })
      )
      expect(shortExpanded.displayName).toBe("Bash")
      expect(shortExpanded.argSummary).toBe("gh issue list --json number,title,labels")
      expect(shortExpanded.lines[0]?.text).toBe("[]")
      expect(shortExpanded.lines.some((l) => l.gutter === "  $  ")).toBe(false)

      const strippedCmd = `cd ${cwd} && pnpm test`
      const strippedCollapsed = renderBashTool(
        {
          id: "bash-cd-collapsed",
          name: "bash",
          state: "success",
          args: { command: strippedCmd },
          stdout: "ok\n",
          exitCode: 0
        },
        makeCtx({ cwd, expansionMode: "collapsed" })
      )
      expect(strippedCollapsed.displayName).toBe("Bash")
      expect(strippedCollapsed.argSummary).toBe("pnpm test")
      expect(strippedCollapsed.lines.some((l) => l.gutter === "  $  ")).toBe(false)

      const strippedExpanded = renderBashTool(
        {
          id: "bash-cd-expanded",
          name: "bash",
          state: "success",
          args: { command: strippedCmd },
          stdout: "ok\n",
          exitCode: 0
        },
        makeCtx({ cwd, expansionMode: "expanded" })
      )
      expect(strippedExpanded.lines[0]?.gutter).toBe("  $  ")
      expect(strippedExpanded.lines[0]?.text).toBe(strippedCmd)
      expect(strippedExpanded.lines[1]?.text).toBe("ok")

      const longCmd = `echo ${"a".repeat(120)}`
      const longExpanded = renderBashTool(
        {
          id: "bash-long-expanded",
          name: "bash",
          state: "success",
          args: { command: longCmd },
          stdout: "done\n",
          exitCode: 0
        },
        makeCtx({ expansionMode: "expanded" })
      )
      expect(longExpanded.argSummary.length).toBeLessThanOrEqual(100)
      expect(longExpanded.lines[0]?.gutter).toBe("  $  ")
      expect(longExpanded.lines[0]?.text).toBe(longCmd)
    })
  })
})

describe("GB-05: BashTailBuffer \\r overwrite, ANSI SGR output & settled footer (#14861)", () => {
  describe("BashTailBuffer", () => {
    it("handles \\r\\n normally including \\r at end of chunk 1 + \\n at start of chunk 2", () => {
      const buf = new BashTailBuffer()
      buf.appendStdout("line one\r")
      // Trailing \r before \n must keep line one visible in live tail
      expect(buf.getLiveTail().visible).toEqual([{ stream: "stdout", text: "line one" }])

      buf.appendStdout("\nline two\r\nline three\n")
      expect(buf.getFullStdout()).toBe("line one\nline two\nline three")
      expect(buf.getStats().stdoutLines).toBe(3)
      expect(buf.getStats().totalBytes).toBe(
        Buffer.byteLength("line one\r\nline two\r\nline three\n", "utf8")
      )
    })

    it("handles bare \\r progress overwrites across chunks and keeps trailing \\r visible", () => {
      const buf = new BashTailBuffer()
      buf.appendStdout("Downloading 10%\r")
      expect(buf.getLiveTail().visible).toEqual([{ stream: "stdout", text: "Downloading 10%" }])
      expect(buf.getStats().totalLines).toBe(1)

      buf.appendStdout("Downloading 50%\r")
      expect(buf.getLiveTail().visible).toEqual([{ stream: "stdout", text: "Downloading 50%" }])
      expect(buf.getStats().totalLines).toBe(1)

      buf.appendStdout("Downloading 100%\n")
      expect(buf.getFullStdout()).toBe("Downloading 100%")
      expect(buf.getStats().totalLines).toBe(1)
    })

    it("performs cell-atomic \\r overwrite over ANSI SGR without slicing escapes", () => {
      const buf = new BashTailBuffer()
      const payload = "\x1b[32mProgress 50%\x1b[0m\rDone\n"
      buf.appendStdout(payload)

      const committed = buf.getFullStdout()
      expect(committed).not.toContain("Done2m")
      const spans = parseAnsiSgrSpans(committed, "#a1a1aa", DARKLIT_PSIONIC_THEME)
      expect(spans.map((s) => s.text).join("")).toBe("Doneress 50%")
      expect(spans[0]).toEqual({ text: "Done" })
      expect(spans[1]?.text).toBe("ress 50%")
      expect(spans[1]?.fg).toBe("#4ade80")
      expect(buf.getStats().totalBytes).toBe(Buffer.byteLength(payload, "utf8"))
    })

    it("supports CSI \\x1b[K, \\x1b[0K (erase to EOL) and \\x1b[2K (erase entire line)", () => {
      const buf = new BashTailBuffer()
      buf.appendStdout("\x1b[32mProgress 50%\x1b[0m\rDone\x1b[K\n")
      buf.appendStdout("abcdefgh\r123\x1b[0K\n")
      buf.appendStdout("\x1b[31mStale progress\x1b[0m\r\x1b[2K\x1b[1;32mFinished!\x1b[0m\n")

      const lines = buf.getFullStdout().split("\n")
      expect(lines[0]).toBe("Done")
      expect(lines[1]).toBe("123")
      const finishedSpans = parseAnsiSgrSpans(lines[2]!, "#a1a1aa", DARKLIT_PSIONIC_THEME)
      expect(finishedSpans).toEqual([{ text: "Finished!", bold: true, fg: "#4ade80" }])
    })

    it("handles split ANSI escapes and unterminated OSC interrupted by SGR across chunk boundaries", () => {
      const buf = new BashTailBuffer()
      buf.appendStdout("\x1b[3")
      buf.appendStdout("2mPASS\x1b[0m\n")
      buf.appendStdout("\x1b]0;spoofed-title\x1b")
      buf.appendStdout("[31mFAIL\x1b[0m\n")

      const lines = buf.getFullStdout().split("\n")
      expect(parseAnsiSgrSpans(lines[0]!, "#a1a1aa", DARKLIT_PSIONIC_THEME)).toEqual([
        { text: "PASS", fg: "#4ade80" }
      ])
      expect(parseAnsiSgrSpans(lines[1]!, "#a1a1aa", DARKLIT_PSIONIC_THEME)).toEqual([
        { text: "FAIL", fg: "#f87171" }
      ])
    })

    it("tracks exact UTF-8 byte count including emoji, ANSI escapes, and overwritten \\r payloads", () => {
      const buf = new BashTailBuffer()
      const c1 = "\x1b[33m⏳ step 1\x1b[0m\r"
      const c2 = "\x1b[32m✅ done\x1b[0m\x1b[K\n"
      buf.appendStdout(c1)
      buf.appendStdout(c2)

      expect(buf.getStats().totalBytes).toBe(
        Buffer.byteLength(c1, "utf8") + Buffer.byteLength(c2, "utf8")
      )
      const spans = parseAnsiSgrSpans(buf.getFullStdout(), "#a1a1aa", DARKLIT_PSIONIC_THEME)
      expect(spans.map((s) => s.text).join("")).toBe("✅ done")
    })
  })

  describe("renderBashTool ANSI SGR, pre-wrap sanitization, 3-state expansion & settled footer", () => {
    it("sanitizes ANSI BEFORE visual column wrapping so escape bytes never inflate width or split mid-escape", () => {
      // availableWidth at maxWidth=80 is 73.
      // Visible text is 60 chars (<= 73), raw ANSI string is 83 bytes (> 73).
      const visible60 = "x".repeat(60)
      const ansiLine = `\x1b[38;2;100;200;150m${visible60}\x1b[0m`

      const plan = renderBashTool(
        {
          id: "bash-ansi-nowrap",
          name: "bash",
          state: "success",
          args: { command: "echo colored" },
          stdout: ansiLine,
          exitCode: 0
        },
        makeCtx({ maxWidth: 80, expansionMode: "collapsed" })
      )

      expect(plan.truncatedLineCount).toBe(0)
      expect(plan.lines).toHaveLength(1)
      expect(plan.lines[0]?.text).toBe(visible60)
      expect(plan.lines[0]?.styledSpans).toEqual([{ text: visible60, fg: "#64c896" }])
      expect(plan.lines[0]?.styled).toBeDefined()
    })

    it("wraps long ANSI-colored lines by visible columns while preserving style across chunks and zero leaked escapes", () => {
      // availableWidth at maxWidth=47 is 40; 150 visible chars wraps into 4 visual lines -> truncated to 3 + footer.
      const longAnsi = `\x1b[1;32m${"a".repeat(150)}\x1b[0m`
      const plan = renderBashTool(
        {
          id: "bash-ansi-wrap",
          name: "bash",
          state: "success",
          args: { command: "echo long" },
          stdout: longAnsi,
          exitCode: 0,
          durationMs: 250
        },
        makeCtx({ maxWidth: 47, expansionMode: "collapsed" })
      )

      const contentRows = plan.lines.filter((l) => !l.isTruncationHint)
      expect(contentRows).toHaveLength(3)
      for (const row of contentRows) {
        expect(row.text).not.toContain("\x1b")
        expect(row.text.length).toBeLessThanOrEqual(40)
        expect(row.styledSpans?.[0]?.fg).toBe("#4ade80")
        expect(row.styledSpans?.[0]?.bold).toBe(true)
        expect(row.styled).toBeDefined()
      }
      expect(contentRows[2]?.text.endsWith("...")).toBe(true)
      expect(plan.truncatedLineCount).toBe(1)

      const footer = plan.lines.find((l) => l.isFooter)
      expect(footer?.text).toBe("Done · 250ms · +1 line (click or ctrl+o to expand)")
      expect(footer?.isTruncationHint).toBe(true)
    })

    it("strips adversarial OSC-52, CSI-2J, DCS, and C0/C1 escapes from line.text in both live and settled modes", () => {
      const hostile = "\x1b]52;c;cHduZWQ=\x07safe\x1b[2J text\x1bPignored\x1b\\\x00\x07\x9b31m!"

      const running = renderBashTool(
        {
          id: "bash-hostile-live",
          name: "bash",
          state: "running",
          args: { command: "cat untrusted" },
          liveTail: [{ stream: "stdout", text: hostile }],
          elapsedMs: 500
        },
        makeCtx()
      )
      expect(running.lines[0]?.text).toBe("safe text!")
      expect(running.lines[0]?.text).not.toMatch(/[\x00-\x1f\x7f-\x9f]/)

      const settled = renderBashTool(
        {
          id: "bash-hostile-settled",
          name: "bash",
          state: "success",
          args: { command: "cat untrusted" },
          stdout: `${hostile}\n`,
          exitCode: 0
        },
        makeCtx()
      )
      expect(settled.lines[0]?.text).toBe("safe text!")
      expect(settled.lines[0]?.text).not.toMatch(/[\x00-\x1f\x7f-\x9f]/)
    })

    it("respects suppressDecorativeBg and mono/light themes in ANSI SGR rendering", () => {
      const bgLine = "\x1b[32;41mALERT\x1b[0m\n"

      const normal = renderBashTool(
        {
          id: "bash-bg-normal",
          name: "bash",
          state: "success",
          args: { command: "echo alert" },
          stdout: bgLine,
          exitCode: 0
        },
        makeCtx({ suppressDecorativeBg: false })
      )
      expect(normal.lines[0]?.styledSpans?.[0]?.bg).toBe("#7f1d1d")
      expect(normal.lines[0]?.styledSpans?.[0]?.fg).toBe("#4ade80")

      const suppressed = renderBashTool(
        {
          id: "bash-bg-suppressed",
          name: "bash",
          state: "success",
          args: { command: "echo alert" },
          stdout: bgLine,
          exitCode: 0
        },
        makeCtx({ suppressDecorativeBg: true })
      )
      expect(suppressed.lines[0]?.styledSpans?.[0]?.bg).toBeUndefined()
      expect(suppressed.lines[0]?.styledSpans?.[0]?.fg).toBe("#4ade80")

      const mono = renderBashTool(
        {
          id: "bash-mono",
          name: "bash",
          state: "success",
          args: { command: "echo alert" },
          stdout: bgLine,
          exitCode: 0
        },
        makeCtx({ theme: MONO_PSIONIC_THEME })
      )
      expect(mono.lines[0]?.text).toBe("ALERT")
      expect(mono.lines[0]?.styledSpans).toEqual([{ text: "ALERT" }])
      expect(mono.lines[0]?.styled).toBeUndefined()

      const light = renderBashTool(
        {
          id: "bash-light",
          name: "bash",
          state: "success",
          args: { command: "echo alert" },
          stdout: bgLine,
          exitCode: 0
        },
        makeCtx({ theme: LIGHT_PSIONIC_THEME })
      )
      expect(light.lines[0]?.styledSpans?.[0]?.fg).toBe("#15803d")
    })

    it("supports 3-state expansion (collapsed=3, preview=10, expanded=all) and concise settled footers", () => {
      const stdout15 = Array.from({ length: 15 }, (_, i) => `line-${i + 1}`).join("\n")

      const collapsed = renderBashTool(
        {
          id: "bash-3state",
          name: "bash",
          state: "success",
          args: { command: "seq 1 15" },
          stdout: stdout15,
          exitCode: 0,
          durationMs: 420
        },
        makeCtx({ expansionMode: "collapsed" })
      )
      expect(collapsed.lines.filter((l) => !l.isTruncationHint)).toHaveLength(3)
      expect(collapsed.truncatedLineCount).toBe(12)
      const collapsedFooter = collapsed.lines.find((l) => l.isFooter)
      expect(collapsedFooter?.text).toBe("Done · 420ms · +12 lines (click or ctrl+o to expand)")
      expect(collapsedFooter?.isTruncationHint).toBe(true)
      expect(collapsedFooter?.gutterSelectable).toBe(false)

      const preview = renderBashTool(
        {
          id: "bash-3state",
          name: "bash",
          state: "success",
          args: { command: "seq 1 15" },
          stdout: stdout15,
          exitCode: 0,
          durationMs: 420
        },
        makeCtx({ expansionMode: "preview" })
      )
      expect(preview.lines.filter((l) => !l.isTruncationHint)).toHaveLength(10)
      expect(preview.truncatedLineCount).toBe(5)
      const previewFooter = preview.lines.find((l) => l.isFooter)
      expect(previewFooter?.text).toBe("Done · 420ms · +5 lines (click or ctrl+o to expand)")

      const expanded = renderBashTool(
        {
          id: "bash-3state",
          name: "bash",
          state: "success",
          args: { command: "seq 1 15" },
          stdout: stdout15,
          exitCode: 0,
          durationMs: 420
        },
        makeCtx({ expansionMode: "expanded" })
      )
      expect(expanded.lines.filter((l) => l.text.startsWith("line-"))).toHaveLength(15)
      expect(expanded.truncatedLineCount).toBe(0)
      expect(expanded.lines.some((l) => l.isFooter)).toBe(false)
    })

    it("renders settled footer chrome for non-zero exit with and without hidden lines, and omits footer on clean short ok runs", () => {
      const errWithHidden = renderBashTool(
        {
          id: "bash-err-hidden",
          name: "bash",
          state: "error",
          outcome: "error",
          exitCode: 2,
          args: { command: "pnpm test" },
          stdout: Array.from({ length: 10 }, (_, i) => `out-${i + 1}`).join("\n"),
          stderr: Array.from({ length: 5 }, (_, i) => `err-${i + 1}`).join("\n"),
          durationMs: 12_400
        },
        makeCtx({ expansionMode: "collapsed" })
      )
      const errHiddenFooter = errWithHidden.lines.find((l) => l.isFooter)
      expect(errHiddenFooter?.text).toBe("Exit 2 · 12.4s · +9 lines (click or ctrl+o to expand)")
      expect(errHiddenFooter?.isTruncationHint).toBe(true)
      expect(errHiddenFooter?.tone).toBe("muted")
      expect(errHiddenFooter?.styled).toBeDefined()

      const errNoHidden = renderBashTool(
        {
          id: "bash-err-short",
          name: "bash",
          state: "error",
          outcome: "error",
          exitCode: 1,
          args: { command: "false" },
          stderr: "boom\n",
          durationMs: 2_400
        },
        makeCtx({ expansionMode: "collapsed" })
      )
      const errShortFooter = errNoHidden.lines.find((l) => l.isFooter)
      expect(errShortFooter?.text).toBe("Exit 1 · 2.4s")
      expect(errShortFooter?.isTruncationHint).toBeUndefined()
      expect(errShortFooter?.tone).toBe("error")

      const okShort = renderBashTool(
        {
          id: "bash-ok-short",
          name: "bash",
          state: "success",
          outcome: "ok",
          exitCode: 0,
          args: { command: "echo hi" },
          stdout: "hi\n",
          durationMs: 15
        },
        makeCtx({ expansionMode: "collapsed" })
      )
      expect(okShort.lines.some((l) => l.isFooter)).toBe(false)
      expect(okShort.lines).toHaveLength(1)
    })

    it("collapses bare \\r progress bars when passed directly in settled stdout", () => {
      const plan = renderBashTool(
        {
          id: "bash-settled-cr",
          name: "bash",
          state: "success",
          args: { command: "curl -O ..." },
          stdout: "  10% ###\r  50% ######\r 100% ##########\x1b[K\nSaved file.bin\n",
          exitCode: 0
        },
        makeCtx()
      )
      expect(plan.lines.map((l) => l.text)).toEqual([" 100% ##########", "Saved file.bin"])
    })

    it("never splits UTF-16 surrogate pairs during ANSI visual wrapping or ellipsis truncation", () => {
      const loneSurrogateRe = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

      // Exact Gate 2 repro: odd availableWidth (40 - 7 = 33) wrapping 25 rockets in preview mode
      const previewPlan = renderBashTool(
        {
          id: "b-emoji-preview",
          name: "bash",
          state: "success",
          outcome: "ok",
          args: { command: "echo" },
          stdout: `\x1b[31m${"🚀".repeat(25)}\x1b[0m`
        },
        makeCtx({
          expansionMode: "preview",
          blinkOn: true,
          prefersReducedMotion: true,
          maxWidth: 40
        })
      )
      expect(previewPlan.lines.length).toBeGreaterThanOrEqual(2)
      expect(previewPlan.lines.map((l) => l.text).join("")).toBe("🚀".repeat(25))
      for (const line of previewPlan.lines) {
        expect(line.text).not.toMatch(loneSurrogateRe)
        for (const span of line.styledSpans ?? []) {
          expect(span.text).not.toMatch(loneSurrogateRe)
        }
      }

      // Truncation with ellipsis (`...`) across both odd (maxWidth=40 -> width=33) and even (maxWidth=39 -> width=32) widths
      for (const maxWidth of [39, 40]) {
        const truncatedPlan = renderBashTool(
          {
            id: `b-emoji-trunc-${maxWidth}`,
            name: "bash",
            state: "success",
            outcome: "ok",
            args: { command: "echo" },
            stdout: `\x1b[31m${"🚀".repeat(80)}\x1b[0m`
          },
          makeCtx({
            expansionMode: "collapsed",
            maxWidth
          })
        )
        const contentLines = truncatedPlan.lines.filter((l) => !l.isTruncationHint)
        expect(contentLines).toHaveLength(3)
        expect(contentLines[2]?.text.endsWith("...")).toBe(true)
        for (const line of truncatedPlan.lines) {
          expect(line.text).not.toMatch(loneSurrogateRe)
          for (const span of line.styledSpans ?? []) {
            expect(span.text).not.toMatch(loneSurrogateRe)
          }
        }
      }
    })

    it("discards malformed CSI sequences with intermediate-range bytes (ECMA-48 CSI_IGNORE) in BashTailBuffer", () => {
      const buf = new BashTailBuffer()
      buf.appendStdout("\x1b[38;2;-1;300;0mworld\n")
      // Chunk-split malformed 7-bit CSI
      buf.appendStdout("\x1b[38;2;-1;30")
      buf.appendStdout("0;0mchunked\n")
      // Malformed 8-bit C1 CSI (0x9B)
      buf.appendStdout("\x9b38;2;-1;300;0meightbit\n")
      // Malformed CSI followed by valid SGR
      buf.appendStdout("\x1b[38;2;-1;300;0m\x1b[32mok\x1b[0m\n")

      const lines = buf.getFullStdout().split("\n")
      expect(lines[0]).toBe("world")
      expect(lines[1]).toBe("chunked")
      expect(lines[2]).toBe("eightbit")
      expect(parseAnsiSgrSpans(lines[3]!, "#a1a1aa", DARKLIT_PSIONIC_THEME)).toEqual([
        { text: "ok", fg: "#4ade80" }
      ])
    })
  })
})
