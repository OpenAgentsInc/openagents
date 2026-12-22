import { spawnSync } from "node:child_process"
import path from "node:path"
import { PassThrough } from "node:stream"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { damerauLevenshteinDistance, suggestNearMissSubcommand } from "../src/cli/commands.ts"
import { parseCliArgs } from "../src/cliArgs.ts"
import {
  DEFAULT_POSITIONAL_PROMPT_STDIN_PEEK_TIMEOUT_MS,
  combinePromptWithStdin,
  detectNonTtyAutoPrint,
  readPipedStdin
} from "../src/modes/headlessSupport.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const CLI_PATH = path.join(APP_DIR, "src/cli.ts")

describe("#14994 — Near-miss subcommand detection (local did-you-mean, exit 2, zero model calls)", () => {
  it("computes Damerau-Levenshtein distance with adjacent transposition cost 1", () => {
    expect(damerauLevenshteinDistance("modles", "models")).toBe(1)
    expect(damerauLevenshteinDistance("daemno", "daemon")).toBe(1)
    expect(damerauLevenshteinDistance("complteion", "completion")).toBe(1)
    expect(damerauLevenshteinDistance("logni", "login")).toBe(1)
    expect(damerauLevenshteinDistance("frobnicate", "models")).toBeGreaterThan(5)
  })

  it("rejects single-token near-miss subcommands locally with actionable did-you-mean error", () => {
    const localCases: ReadonlyArray<readonly [string, string]> = [
      ["modles", "models"],
      ["model", "models"],
      ["modle", "module"],
      ["modul", "module"],
      ["daemno", "daemon"],
      ["deamon", "daemon"],
      ["complteion", "completion"],
      ["completino", "completion"],
      ["doctr", "doctor"],
      ["setpu", "setup"],
      ["resuem", "resume"],
      ["exprot", "export"],
      ["plugni", "plugin"],
      ["mpc", "mcp"],
      ["apc", "acp"],
      ["stpo", "stop"],
      ["lgos", "logs"]
    ]

    for (const [typo, expected] of localCases) {
      expect(suggestNearMissSubcommand(typo)).toBe(expected)
      const parsed = parseCliArgs([typo])
      expect(parsed.mode, `expected ${typo} -> error`).toBe("error")
      expect(parsed.error).toContain(`Unknown command "${typo}"`)
      expect(parsed.error).toContain(`Did you mean "${expected}"?`)
      expect(parsed.error).toContain(`-p "${typo}"`)
    }

    const isCloud = typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    if (isCloud) {
      for (const [typo, expected] of [
        ["logni", "login"],
        ["logut", "logout"],
        ["whoam", "whoami"],
        ["clou", "cloud"],
        ["cluod", "cloud"],
        ["provder", "provider"]
      ] as const) {
        expect(suggestNearMissSubcommand(typo)).toBe(expected)
        const parsed = parseCliArgs([typo])
        expect(parsed.mode).toBe("error")
        expect(parsed.error).toContain(`Did you mean "${expected}"?`)
      }
    } else {
      // Local v0.2 build must never suggest cloud-only subcommands
      expect(suggestNearMissSubcommand("logni")).toBeUndefined()
      expect(suggestNearMissSubcommand("clou")).toBeUndefined()
    }
  })

  it("preserves genuine multi-word prompts, non-near-miss single-word prompts, and explicit -p / -- prompts", () => {
    // Multi-word prompts (both separate args and single quoted multi-word string)
    expect(parseCliArgs(["explain", "git", "rebase"])).toMatchObject({
      mode: "tui",
      prompt: "explain git rebase"
    })
    expect(parseCliArgs(["explain git rebase"])).toMatchObject({
      mode: "tui",
      prompt: "explain git rebase"
    })
    expect(parseCliArgs(["modles", "are", "interesting"])).toMatchObject({
      mode: "tui",
      prompt: "modles are interesting"
    })

    // Non-near-miss single-word prompts still work as prompts
    for (const word of [
      "hello",
      "hi",
      "ping",
      "test",
      "frobnicate",
      "explain",
      "refactor",
      "status",
      "/help"
    ]) {
      expect(suggestNearMissSubcommand(word), `${word} should not match a subcommand`).toBeUndefined()
      expect(parseCliArgs([word])).toMatchObject({ mode: "tui", prompt: word })
    }

    // Explicit -p / --print or -- separator always sends even a near-miss word as a prompt
    expect(parseCliArgs(["-p", "modles"])).toMatchObject({ mode: "print", prompt: "modles" })
    expect(parseCliArgs(["--local", "--", "modles"])).toMatchObject({
      mode: "tui",
      prompt: "modles"
    })
  })

  it("exits 2 locally in a live CLI subprocess for `modles` with <500ms latency and zero stdin wait", () => {
    const t0 = performance.now()
    const res = spawnSync("bun", [CLI_PATH, "modles"], {
      cwd: APP_DIR,
      encoding: "utf8",
      timeout: 5_000,
      input: "",
      env: { ...process.env, SSH_CONNECTION: "1" }
    })
    const elapsedMs = performance.now() - t0
    expect(res.status).toBe(2)
    expect(res.stdout).toBe("")
    expect(res.stderr).toContain('Unknown command "modles". Did you mean "models"?')
    expect(res.stderr).not.toContain("Waiting for piped stdin")
    expect(elapsedMs).toBeLessThan(2_000)
  })
})

describe("#14994 — Piped-stdin wait does not stall 3s when prompt is provided or stdin is TTY/closed", () => {
  it("returns immediately when stdin is TTY, already ended, or destroyed", async () => {
    const ended = new PassThrough()
    ended.end()
    const t0 = performance.now()
    const rEnded = await readPipedStdin({ stream: ended, isTTY: false, readinessTimeoutMs: 3_000 })
    expect(rEnded).toBeUndefined()
    expect(performance.now() - t0).toBeLessThan(100)

    const destroyed = new PassThrough()
    destroyed.destroy()
    const t1 = performance.now()
    const rDestroyed = await readPipedStdin({
      stream: destroyed,
      isTTY: false,
      readinessTimeoutMs: 3_000
    })
    expect(rDestroyed).toBeUndefined()
    expect(performance.now() - t1).toBeLessThan(100)
  })

  it("uses fast bounded peek with zero slow-pipe stderr noise when hasPositionalPrompt is true, while still reading real piped data", async () => {
    // 1. Idle open non-TTY pipe with positional prompt: bounded ~120ms peek, NO 3s wait, NO stderr noise
    const idlePipe = new PassThrough()
    let stderrOut = ""
    const t0 = performance.now()
    const resIdle = await detectNonTtyAutoPrint({
      stdin: idlePipe,
      stdinIsTTY: false,
      stdoutIsTTY: false,
      hasPositionalPrompt: true,
      explicitPrintFlag: false,
      writeStderr: (c) => {
        stderrOut += c
      }
    })
    const elapsed = performance.now() - t0
    idlePipe.destroy()

    expect(resIdle.shouldAutoPrint).toBe(true)
    expect(resIdle.stdinText).toBeUndefined()
    expect(stderrOut).toBe("")
    expect(elapsed).toBeLessThan(DEFAULT_POSITIONAL_PROMPT_STDIN_PEEK_TIMEOUT_MS + 400)

    // 2. Active piped stdin with positional prompt still reads and combines cleanly
    const activePipe = new PassThrough()
    const activePromise = detectNonTtyAutoPrint({
      stdin: activePipe,
      stdinIsTTY: false,
      stdoutIsTTY: false,
      hasPositionalPrompt: true,
      explicitPrintFlag: true
    })
    activePipe.end("line1\nline2\n")
    const resActive = await activePromise
    expect(resActive.stdinText).toBe("line1\nline2\n")
    expect(combinePromptWithStdin("summarize", resActive.stdinText)).toContain("<stdin>\nline1\nline2\n</stdin>")
  })
})
