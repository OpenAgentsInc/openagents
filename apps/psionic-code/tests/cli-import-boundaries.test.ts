/**
 * CLI Frontend Import Boundaries, Declarative `Spec`/`Runtime`, `CliFlag.optionalValue`,
 * `ShutdownDeadline`, Exit-Code `2` Gate, and `<35ms` Cold-Start Verification (#14797).
 *
 * Metafile boundary pattern adapted from `anomalyco/opencode`
 * (`packages/cli/test/import-boundaries.test.ts` @ `611984b651`, MIT).
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Duration, Effect, FileSystem, Layer, Option, Path, Stdio, Terminal } from "effect"
import { Argument, CliConfig, CliOutput, Flag, GlobalFlag } from "effect/cli"
import { ChildProcessSpawner } from "effect/process"
import { afterEach, describe, expect, it } from "vitest"
import { formatHelp, parseCliArgs, redactCliArgsForLog } from "../src/cli.ts"
import { extractPerfBenchArgs } from "../src/cliArgs.ts"
import { StartupProfiler } from "../src/telemetry/startupProfiler.ts"
import { CliFlag } from "../src/cli/flag.ts"
import { Runtime } from "../src/cli/runtime.ts"
import { Spec } from "../src/cli/spec.ts"
import { getPsionicFeatureFlags } from "../src/features.ts"
import {
  ShutdownDeadline,
  TERMINAL_RESTORE_SEQUENCE,
  Teardown,
  restoreTerminalSync
} from "../src/runtime/shutdown.ts"
import { EXTERNAL_OPENTUI_NATIVE_PKGS, LOCAL_PSIONIC_DEFINE_ARGS } from "../scripts/verify-local-bundle.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(APP_DIR, "../..")
const CLI_PATH = path.join(APP_DIR, "src/cli.ts")

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  Teardown.clear()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function bundleInputs(entrypointRelToApp: string): Promise<ReadonlyArray<string>> {
  const tmpDir = makeTempDir("psionic-cli-boundary-")
  const metafilePath = path.join(tmpDir, "meta.json")
  const outDir = path.join(tmpDir, "out")
  execFileSync(
    "bun",
    [
      "build",
      "--target=bun",
      "--format=esm",
      ...LOCAL_PSIONIC_DEFINE_ARGS,
      ...EXTERNAL_OPENTUI_NATIVE_PKGS.flatMap((pkg) => ["--external", pkg]),
      `--metafile=${metafilePath}`,
      `--outdir=${outDir}`,
      path.join(APP_DIR, entrypointRelToApp)
    ],
    { cwd: APP_DIR, stdio: "pipe", timeout: 30_000 }
  )
  const metadata: { readonly inputs: Readonly<Record<string, unknown>> } = JSON.parse(
    fs.readFileSync(metafilePath, "utf8")
  )
  return Object.keys(metadata.inputs).map((input) =>
    path.relative(REPO_ROOT, path.resolve(APP_DIR, input)).replaceAll(path.sep, "/")
  )
}

const unusedDie = () => Effect.die(new Error("unused"))
const SyncTestCliLayer = Layer.mergeAll(
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(100),
      rows: Effect.succeed(24),
      size: unusedDie(),
      readInput: unusedDie(),
      readLine: unusedDie(),
      display: () => Effect.void
    })
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(unusedDie)
  ),
  CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }),
  CliOutput.layerPresenter({ present: () => Effect.void })
)

describe("CLI import boundaries (`bun build --metafile`)", () => {
  it("keeps declarative CLI spec/runtime/flag/commands/cliArgs 100% free of TUI, modes, and chat engine modules", async () => {
    for (const entry of [
      "src/cli/flag.ts",
      "src/cli/spec.ts",
      "src/cli/runtime.ts",
      "src/cli/commands.ts",
      "src/cliArgs.ts"
    ]) {
      const inputs = await bundleInputs(entry)
      expect(
        inputs.filter(
          (f) =>
            f.includes("apps/psionic-code/src/tui/") ||
            f.includes("@opentui/") ||
            f.includes("apps/psionic-code/src/modes/") ||
            f.includes("apps/psionic-code/src/chat/")
        ),
        `${entry} pulled forbidden heavy modules`
      ).toEqual([])
    }
  })

  it("keeps lightweight CLI utility modes and headless/ACP/MCP/daemon servers isolated from interactive TUI renderables", async () => {
    for (const utilityEntry of [
      "src/modes/exportCli.ts",
      "src/modes/mcpCli.ts",
      "src/modes/completionCli.ts"
    ]) {
      const inputs = await bundleInputs(utilityEntry)
      expect(
        inputs.filter((f) => f.includes("apps/psionic-code/src/tui/") || f.includes("@opentui/")),
        `${utilityEntry} must not pull any TUI module`
      ).toEqual([])
    }

    for (const nonTuiEntry of [
      "src/modes/headless.ts",
      "src/modes/doctorCli.ts",
      "src/modes/acp.ts",
      "src/modes/mcpServer.ts",
      "src/server/client.ts"
    ]) {
      const inputs = await bundleInputs(nonTuiEntry)
      expect(inputs).not.toContain("apps/psionic-code/src/tui/chatApp.ts")
      expect(inputs).not.toContain("apps/psionic-code/src/tui/toolRenderers.ts")
      expect(inputs).not.toContain("apps/psionic-code/src/tui/trustDialog.ts")
    }
  })

  it("keeps src/cli.ts strictly lazy with zero static value imports of TUI, modes, chat, daemon, or MCP", () => {
    const cliSource = fs.readFileSync(CLI_PATH, "utf8")
    const staticValueImports = cliSource
      .split(/\r?\n/)
      .filter((line) => /^\s*import\s+(?!type\b)/.test(line))

    for (const forbidden of [
      "./tui/",
      "./modes/",
      "./chat/",
      "./daemon/",
      "./server/",
      "./mcp/",
      "./remote/"
    ]) {
      expect(
        staticValueImports.some((line) => line.includes(forbidden)),
        `src/cli.ts must not statically import ${forbidden}`
      ).toBe(false)
    }
  })

  it("enforces #14899 thin-client boundaries: retired src/daemon deleted, acp <= 350 LOC, zero engine imports in src/tui/** or acp/headless, and zero interior Effect.runPromise escapes", async () => {
    expect(fs.existsSync(path.join(APP_DIR, "src/daemon"))).toBe(false)

    const acpPath = path.join(APP_DIR, "src/modes/acp.ts")
    const acpSource = fs.readFileSync(acpPath, "utf8")
    const acpLines = acpSource.split(/\r?\n/).length
    expect(acpLines).toBeLessThanOrEqual(350)
    expect(acpSource).not.toMatch(/from\s+["']\.\.\/(chat|daemon|server)\//)
    expect(acpSource).not.toContain("@openagentsinc/agent/psionic-engine")

    const acpBundle = await bundleInputs("src/modes/acp.ts")
    expect(
      acpBundle.filter((f) => f.includes("apps/psionic-code/src/chat/")),
      "src/modes/acp.ts must not bundle any src/chat/* module"
    ).toEqual([])

    const headlessSource = fs.readFileSync(path.join(APP_DIR, "src/modes/headless.ts"), "utf8")
    expect(headlessSource).not.toMatch(/from\s+["']\.\.\/(chat|daemon|hooks)\//)
    expect(headlessSource).not.toContain("new ChatSession")

    const runnerSource = fs.readFileSync(path.join(APP_DIR, "src/remote/runner.ts"), "utf8")
    expect(runnerSource).not.toContain("new ChatSession")

    const walkTsFiles = (dir: string): Array<string> => {
      const out: Array<string> = []
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walkTsFiles(full))
        else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full)
      }
      return out
    }

    const forbiddenTuiEngineImportRe =
      /(?:from|import\s*\()\s*["'](?:\.\.\/(?:\.\.\/)?(?:chat\/(?:session|turnLoop|turnToolExecutor|streamingToolExecutor|compaction|speculativeCompaction|turnSnapshots|subagent|localPsionic)|runtime\/taskRuntime|hooks\/runner|server\/|daemon\/)|@openagentsinc\/agent\/psionic-engine)/

    for (const tuiFile of walkTsFiles(path.join(APP_DIR, "src/tui"))) {
      const rel = path.relative(APP_DIR, tuiFile).replaceAll(path.sep, "/")
      const src = fs.readFileSync(tuiFile, "utf8")
      expect(forbiddenTuiEngineImportRe.test(src), `${rel} must not import engine internals`).toBe(false)
      expect(src.includes("new ChatSession"), `${rel} must not instantiate ChatSession`).toBe(false)
    }

    const tuiBundle = await bundleInputs("src/tui/chatApp.ts")
    expect(tuiBundle).not.toContain("apps/psionic-code/src/chat/session.ts")
    expect(tuiBundle).not.toContain("apps/psionic-code/src/chat/turnLoop.ts")
    expect(tuiBundle).not.toContain("apps/psionic-code/src/chat/turnToolExecutor.ts")

    // Zero raw `Effect.runPromise(` calls across core chat, TUI, hooks, server, ACP, headless, and remote runner
    for (const dirRel of ["src/chat", "src/tui", "src/hooks", "src/server"]) {
      for (const file of walkTsFiles(path.join(APP_DIR, dirRel))) {
        const rel = path.relative(APP_DIR, file).replaceAll(path.sep, "/")
        const src = fs.readFileSync(file, "utf8")
        expect(/\bEffect\.runPromise\s*\(/.test(src), `${rel} contains raw Effect.runPromise(`).toBe(false)
      }
    }
    for (const fileRel of [
      "src/modes/acp.ts",
      "src/modes/headless.ts",
      "src/modes/headlessSupport.ts",
      "src/remote/runner.ts"
    ]) {
      const src = fs.readFileSync(path.join(APP_DIR, fileRel), "utf8")
      expect(/\bEffect\.runPromise\s*\(/.test(src), `${fileRel} contains raw Effect.runPromise(`).toBe(false)
    }
  })
})

describe("Declarative `Spec.make`, `Runtime.handlers`, and `CliFlag.optionalValue`", () => {
  it("expands multi-alias sibling commands, hides unlisted commands from help, and loads handlers lazily", async () => {
    let loadedCount = 0
    const seen: Array<string> = []
    const demoRoot = Spec.make("demo", {
      description: "Demo root",
      params: {
        worktree: CliFlag.optionalValue("worktree", "name").pipe(Flag.withAlias("w")),
        prompt: Argument.String("prompt").pipe(Argument.variadic({ min: 0 }))
      },
      commands: [
        Spec.make("upgrade", {
          description: "Upgrade binary",
          aliases: ["update", "up"]
        }),
        Spec.make("secret-internal", {
          description: "Hidden internal command",
          hidden: true
        })
      ]
    })

    const demoHandlers = Runtime.handlers(demoRoot, {
      $: async () => {
        loadedCount += 1
        return {
          default: Runtime.handler(demoRoot, (input) =>
            Effect.sync(() => {
              const wt = Option.getOrUndefined(input.worktree)
              seen.push(`root:${String(wt)}:${input.prompt.join(" ")}`)
            })
          )
        }
      },
      upgrade: async () => {
        loadedCount += 1
        return {
          default: Runtime.handler(demoRoot.commands.upgrade, () =>
            Effect.sync(() => {
              seen.push("upgrade")
            })
          )
        }
      },
      "secret-internal": async () => {
        loadedCount += 1
        return {
          default: Runtime.handler(demoRoot.commands["secret-internal"], () =>
            Effect.sync(() => {
              seen.push("secret-internal")
            })
          )
        }
      }
    })

    // Zero handler modules loaded before execution
    expect(loadedCount).toBe(0)

    const run = Runtime.runWith(demoRoot, demoHandlers, { version: "1.0.0", renderErrors: false })
    await Effect.runPromise(run(["-w", "fix parser bug"]).pipe(Effect.provide(SyncTestCliLayer)))
    await Effect.runPromise(run(["-w=feat-branch", "ship it"]).pipe(Effect.provide(SyncTestCliLayer)))
    await Effect.runPromise(run(["update"]).pipe(Effect.provide(SyncTestCliLayer)))
    await Effect.runPromise(run(["up"]).pipe(Effect.provide(SyncTestCliLayer)))
    await Effect.runPromise(run(["secret-internal"]).pipe(Effect.provide(SyncTestCliLayer)))

    expect(seen).toEqual([
      "root:true:fix parser bug",
      "root:feat-branch:ship it",
      "upgrade",
      "upgrade",
      "secret-internal"
    ])
  })

  it("supports piped `-p`, redacts secret CLI args, and enforces locked CLI exclusions + exit code 2", () => {
    expect(parseCliArgs(["-p"], { stdinIsPiped: true })).toMatchObject({
      mode: "print",
      prompt: undefined
    })
    expect(parseCliArgs(["-p", "summarize module"])).toMatchObject({
      mode: "print",
      prompt: "summarize module"
    })

    expect(redactCliArgsForLog(["login", "--api-key", "oa_live_secret123"])).toEqual([
      "login",
      "--api-key",
      "<redacted>"
    ])
    expect(redactCliArgsForLog(["--token=tok_secret", "provider", "add", "demo", "sk_live_x"])).toEqual([
      "--token=<redacted>",
      "provider",
      "add",
      "demo",
      "<redacted>"
    ])

    // Locked exclusions from 11-intentional-exclusions-and-simplifications.md
    const help = formatHelp()
    for (const excluded of ["--plugin-dir", "--ide", "--harness"]) {
      expect(parseCliArgs([excluded]).mode).toBe("error")
      expect(help).not.toContain(excluded)
    }
    // Internal --perf-bench fast-path (#15119) must never alter public --help or Commands spec
    expect(help).not.toContain("--perf-bench")
    expect(extractPerfBenchArgs(["--bare", "--perf-bench", "--perf-bench-out", "/tmp/r.json"])).toEqual({
      strippedArgv: ["--bare"],
      perfBench: true,
      perfBenchOut: "/tmp/r.json"
    })
    expect(parseCliArgs(["--bare", "--perf-bench", "--perf-bench-out=/tmp/r.json"])).toMatchObject({
      mode: "tui",
      bare: true,
      perfBench: true,
      perfBenchOut: "/tmp/r.json"
    })

    const benchProfiler = new StartupProfiler({
      env: { PSIONIC_PERF_BENCH: "1" },
      originMs: 10
    })
    expect(benchProfiler.enabled).toBe(true)
    expect(benchProfiler.reportToStderr).toBe(false)
    benchProfiler.measureSync("parse-args", () => 42)
    expect(typeof benchProfiler.toPhasesRecord()["parse-args"]).toBe("number")

    // Subprocess verification: top-level NO_PROXY + OSC7577_TOKEN scrub + exit code 2 on invalid/gated invocations
    const runSub = (args: ReadonlyArray<string>, extraEnv?: Record<string, string>) =>
      spawnSync("bun", [CLI_PATH, ...args], {
        cwd: APP_DIR,
        encoding: "utf8",
        timeout: 15_000,
        env: {
          ...process.env,
          SSH_CONNECTION: "1",
          OSC7577_TOKEN: "osc_secret_should_be_scrubbed",
          NO_PROXY: "internal.corp",
          ...extraEnv
        }
      })

    const badFlag = runSub(["--definitely-unknown-flag"])
    expect(badFlag.status).toBe(2)
    expect(badFlag.stdout).toBe("")
    expect(badFlag.stderr.length).toBeGreaterThan(0)

    const badMcp = runSub(["mcp", "bogus"])
    expect(badMcp.status).toBe(2)
    expect(badMcp.stdout).toBe("")

    const flags = getPsionicFeatureFlags()
    if (!flags.cloud) {
      expect(runSub(["login"]).status).toBe(2)
      expect(runSub(["--cloud"]).status).toBe(2)
      const remoteUrl = runSub(["-p", "hi", "--base-url", "https://api.openai.com/v1"])
      expect(remoteUrl.status).toBe(2)
      expect(remoteUrl.stderr.toLowerCase()).toMatch(/non-loopback|blocked/)
    }
  })

  it("initializes loopback NO_PROXY/no_proxy and scrubs OSC7577_TOKEN at cli.ts module load", () => {
    const probe = spawnSync(
      "bun",
      [
        "-e",
        `process.env.NO_PROXY = "corp.local"; process.env.no_proxy = ""; process.env.OSC7577_TOKEN = "leak"; await import(${JSON.stringify(CLI_PATH)}); console.log(JSON.stringify({ NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy, hasOsc: "OSC7577_TOKEN" in process.env }));`
      ],
      { cwd: APP_DIR, encoding: "utf8", timeout: 15_000, env: { ...process.env, SSH_CONNECTION: "1" } }
    )
    expect(probe.status).toBe(0)
    const result: {
      readonly NO_PROXY: string
      readonly no_proxy: string
      readonly hasOsc: boolean
    } = JSON.parse(probe.stdout.trim())
    expect(result.hasOsc).toBe(false)
    expect(result.NO_PROXY).toContain("127.0.0.1")
    expect(result.NO_PROXY).toContain("localhost")
    expect(result.NO_PROXY).toContain("::1")
    expect(result.no_proxy).toBe(result.NO_PROXY)
  })
})

describe("`ShutdownDeadline`, `Teardown.pending()`, TTY-only `SIGHUP`, and `restoreTerminalSync()`", () => {
  it("reports stuck finalizers via Teardown.pending(), restores terminal, and exits 1 on deadline or double-SIGINT", async () => {
    const settle = Teardown.track("mcp-server releasing", Date.now() - 2_400)
    const pendingSnap = Teardown.pending()
    expect(pendingSnap.length).toBe(1)
    expect(pendingSnap[0]?.label).toBe("mcp-server releasing")
    expect(pendingSnap[0]!.ms).toBeGreaterThanOrEqual(2_300)

    const stderrLogs: Array<string> = []
    const exitCodes: Array<number> = []
    const terminalRestores: Array<string> = []

    const beforeSigupCount = process.listenerCount("SIGHUP")
    // Non-TTY install must NOT register a SIGHUP listener (protects `nohup` background daemons)
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* ShutdownDeadline.install({
            deadline: Duration.millis(30),
            logFlush: Duration.millis(5),
            hasTty: false,
            writeStderr: (s) => stderrLogs.push(s),
            exit: (c) => exitCodes.push(c),
            restoreTerminal: () =>
              restoreTerminalSync({
                isTTY: true,
                drainTty: false,
                writeSyncImpl: (seq) => terminalRestores.push(seq)
              })
          })
          expect(process.listenerCount("SIGHUP")).toBe(beforeSigupCount)
          process.emit("SIGTERM")
          yield* Effect.sleep(Duration.millis(80))
        })
      )
    )

    settle()
    expect(Teardown.pending()).toEqual([])
    expect(exitCodes).toEqual([1])
    expect(terminalRestores).toEqual([TERMINAL_RESTORE_SEQUENCE])
    expect(stderrLogs.join("")).toContain("shutdown did not finish within")
    expect(stderrLogs.join("")).toContain("mcp-server releasing")

    // TTY install registers SIGHUP -> forwards SIGTERM, and double-SIGINT exits immediately
    const ttyStderr: Array<string> = []
    const ttyExits: Array<number> = []
    let forwardedSigterm = 0
    let ttyRestored = 0

    const handle = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const installed = yield* ShutdownDeadline.install({
            deadline: Duration.seconds(10),
            logFlush: Duration.millis(5),
            hasTty: true,
            writeStderr: (s) => ttyStderr.push(s),
            exit: (c) => ttyExits.push(c),
            restoreTerminal: () => {
              ttyRestored += 1
            },
            forwardSigterm: () => {
              forwardedSigterm += 1
            }
          })
          expect(process.listenerCount("SIGHUP")).toBe(beforeSigupCount + 1)
          process.emit("SIGHUP")
          expect(forwardedSigterm).toBe(1)

          process.emit("SIGINT")
          process.emit("SIGINT")
          return installed
        })
      )
    )
    handle.off()
    expect(ttyExits).toEqual([1])
    expect(ttyRestored).toBe(1)
    expect(ttyStderr.join("")).toContain("received SIGINT again during shutdown")
  })
})

describe("Compiled binary cold-start latency (< 35ms)", () => {
  const hostSlug = `${process.platform}-${process.arch}`
  const exeName = process.platform === "win32" ? "psionic-code.exe" : "psionic-code"
  const compiledBin = path.join(APP_DIR, "dist", "npm", `psionic-code-${hostSlug}`, "bin", exeName)

  it.skipIf(!fs.existsSync(compiledBin))(
    "confirms via StartupProfiler that compiled `--version` and `--help` finish in < 35ms",
    () => {
      const measureProfiledTotalMs = (flag: string): { readonly profileMs: number; readonly wallMs: number } => {
        // Warm OS page/dyld cache once, then take minimum of 5 runs
        spawnSync(compiledBin, [flag], { stdio: "pipe", timeout: 10_000 })
        let bestProfileMs = Number.POSITIVE_INFINITY
        let bestWallMs = Number.POSITIVE_INFINITY
        for (let i = 0; i < 5; i += 1) {
          const t0 = performance.now()
          const res = spawnSync(compiledBin, [flag], {
            encoding: "utf8",
            timeout: 10_000,
            env: { ...process.env, SSH_CONNECTION: "1", PSIONIC_PROFILE_STARTUP: "1" }
          })
          const wall = performance.now() - t0
          expect(res.status).toBe(0)
          const match = /\[psionic-code startup profile\] total=(\d+(?:\.\d+)?)ms/.exec(res.stderr)
          expect(match, `expected StartupProfiler output in stderr: ${res.stderr}`).not.toBeNull()
          const profileMs = Number.parseFloat(match![1]!)
          if (profileMs < bestProfileMs) bestProfileMs = profileMs
          if (wall < bestWallMs) bestWallMs = wall
        }
        return { profileMs: bestProfileMs, wallMs: bestWallMs }
      }

      const ver = measureProfiledTotalMs("--version")
      const help = measureProfiledTotalMs("--help")
      expect(ver.profileMs).toBeLessThan(35)
      expect(help.profileMs).toBeLessThan(35)
    }
  )
})
